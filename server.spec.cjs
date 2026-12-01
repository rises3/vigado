const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { test } = require('node:test');
const { createApi, createSignature } = require('./server.cjs');
const { hashPassword, verifyPassword } = require('./passwords.cjs');

const merchant = 'TESTMERCHANT';
const secretKey = 'test-secret-key';
const adminPassword = 'test-admin-password';

function signedResponse(data) {
  const body = JSON.stringify(data);
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      signature: createSignature(body, secretKey),
    },
  });
}

async function startTestServer(t, options = {}) {
  const { seed = {}, ...apiOptions } = options;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vigado-api-'));
  const databasePath = path.join(directory, 'db.json');
  fs.writeFileSync(
    databasePath,
    JSON.stringify({
      movies: [
        { id: 'movie-001', title: 'Test film' },
        { id: 'movie-002', title: 'Another film' },
      ],
      seats: [],
      seatActions: [],
      settings: { ticketPriceHuf: 2500 },
      paymentOrders: [],
      accounts: [{ id: 'bootstrap', name: 'Admin', username: 'admin', role: 'admin', active: true }],
      accountCredentials: [{ accountId: 'bootstrap', passwordHash: hashPassword(adminPassword) }],
      ...seed,
    }),
  );

  const server = createApi(databasePath, apiOptions).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: adminPassword, area: 'admin' }),
  });
  assert.equal(login.status, 200);
  const adminCookie = login.headers.get('set-cookie').split(';')[0];

  t.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    fs.rmSync(directory, { recursive: true, force: true });
  });

  return {
    baseUrl,
    databasePath,
    adminCookie,
  };
}

test('cashier and online requests compete atomically for the same seats', async (t) => {
  const { baseUrl, adminCookie, databasePath } = await startTestServer(t);
  const cashier = await (await postJson(`${baseUrl}/admin/accounts`, {
    name: 'Cashier', username: 'cashier', role: 'cashier',
  }, adminCookie)).json();
  await fetch(`${baseUrl}/admin/accounts/${cashier.id}/password`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ password: 'cashier-password' }),
  });
  const login = await postJson(`${baseUrl}/auth/login`, {
    username: 'cashier', password: 'cashier-password', area: 'employee',
  });
  const cashierCookie = login.headers.get('set-cookie').split(';')[0];
  const payload = { movieId: 'movie-001', seatIds: ['A1', 'A2'], expectedTicketPriceHuf: 2500 };
  assert.equal((await postJson(`${baseUrl}/employee/seat-actions`, { ...payload, action: 'purchase' })).status, 401);
  assert.equal((await postJson(`${baseUrl}/employee/seat-actions`, {
    ...payload, action: 'purchase', expectedTicketPriceHuf: 2499,
  }, cashierCookie)).status, 409);

  const results = await Promise.all([
    postJson(`${baseUrl}/seat-actions`, { ...payload, action: 'reserve', channel: 'online' }),
    postJson(`${baseUrl}/employee/seat-actions`, { ...payload, action: 'purchase' }, cashierCookie),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
  const state = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  const seats = state.seats.filter((seat) => seat.movieId === 'movie-001' && payload.seatIds.includes(seat.seatId));
  assert.equal(seats.length, 2);
  assert.equal(new Set(seats.map((seat) => seat.status)).size, 1);
  assert.equal(state.seatActions.length, 1);
  assert.equal(state.seatActions[0].total, 5000);
  assert.equal(state.seatActions[0].ticketPriceHuf, 2500);
  assert.equal((await postJson(`${baseUrl}/employee/seat-actions`, {
    movieId: 'movie-001', seatIds: ['A3', 'A3'], action: 'reserve', expectedTicketPriceHuf: 2500,
  }, cashierCookie)).status, 400);
  const reserved = await postJson(`${baseUrl}/employee/seat-actions`, {
    movieId: 'movie-001', seatIds: ['A4'], action: 'reserve', expectedTicketPriceHuf: 2500,
  }, cashierCookie);
  assert.equal(reserved.status, 201);
  const reservation = (await reserved.json()).transaction;
  assert.equal(reservation.channel, 'cashier');
  assert.equal(reservation.operatorId, cashier.id);
  const sold = await postJson(`${baseUrl}/employee/seat-actions`, {
    movieId: 'movie-001', seatIds: ['A5'], action: 'purchase', expectedTicketPriceHuf: 2500,
  }, cashierCookie);
  assert.equal(sold.status, 201);
  assert.equal((await sold.json()).transaction.status, 'sold');
  await postJson(`${baseUrl}/seat-blocks`, { movieId: 'movie-001', seatId: 'A6', blocked: true }, adminCookie);
  assert.equal((await postJson(`${baseUrl}/employee/seat-actions`, {
    movieId: 'movie-001', seatIds: ['A6'], action: 'purchase', expectedTicketPriceHuf: 2500,
  }, cashierCookie)).status, 409);
});

test('cashier cannot issue a legacy reservation when seat ownership is ambiguous', async (t) => {
  const { baseUrl, adminCookie } = await startTestServer(t, {
    seed: {
      seats: [{ id: 'movie-001-A1', movieId: 'movie-001', seatId: 'A1', status: 'reserved' }],
      seatActions: [
        { id: 'old-1', movieId: 'movie-001', seatIds: ['A1'], action: 'reserve', status: 'reserved' },
        { id: 'old-2', movieId: 'movie-001', seatIds: ['A1'], action: 'reserve', status: 'reserved' },
      ],
    },
  });
  const issue = await postJson(`${baseUrl}/employee/reservations/old-1/issue`, {
    expectedTicketPriceHuf: 2500,
  }, adminCookie);
  assert.equal(issue.status, 409);
  assert.equal((await issue.json()).code, 'RESERVATION_CHANGED');
});

test('a pending online checkout prevents a simultaneous cashier claim', async (t) => {
  let releaseStart;
  let notifyStart;
  const started = new Promise((resolve) => { notifyStart = resolve; });
  const gate = new Promise((resolve) => { releaseStart = resolve; });
  const { baseUrl, adminCookie } = await startTestServer(t, {
    merchant,
    secretKey,
    fetchImpl: async () => {
      notifyStart();
      await gate;
      return signedResponse({ transactionId: 900001234, paymentUrl: 'https://sb-checkout.simplepay.hu/pay/demo' });
    },
  });
  const payment = postJson(`${baseUrl}/payments`, {
    movieId: 'movie-001', seatIds: ['B1'], customerEmail: 'test@example.com', expectedTicketPriceHuf: 2500,
  });
  try {
    await started;
    const cashier = await postJson(`${baseUrl}/employee/seat-actions`, {
      movieId: 'movie-001', seatIds: ['B1'], action: 'reserve', expectedTicketPriceHuf: 2500,
    }, adminCookie);
    assert.equal(cashier.status, 409);
  } finally {
    releaseStart();
  }
  assert.equal((await payment).status, 201);
});

test('cashier issues whole reservations once, preserving locked and legacy prices', async (t) => {
  const { baseUrl, adminCookie, databasePath } = await startTestServer(t, {
    seed: {
      seats: [{ id: 'movie-001-A3', movieId: 'movie-001', seatId: 'A3', status: 'reserved', blocked: true }],
      seatActions: [{ id: 'legacy', movieId: 'movie-001', seatIds: ['A3'], action: 'reserve', status: 'reserved' }],
    },
  });
  const online = await postJson(`${baseUrl}/seat-actions`, {
    movieId: 'movie-001', seatIds: ['A1', 'A2'], action: 'reserve', channel: 'online', expectedTicketPriceHuf: 2500,
  });
  const reservation = (await online.json()).transaction;
  assert.equal(reservation.ticketPriceHuf, 2500);
  await postJson(`${baseUrl}/seat-blocks`, { movieId: 'movie-001', seatId: 'A1', blocked: true }, adminCookie);
  await fetch(`${baseUrl}/movie-prices/movie-001`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ ticketPriceHuf: 3200 }),
  });
  const list = await (await fetch(`${baseUrl}/employee/reservations?movieId=movie-001`, {
    headers: { Cookie: adminCookie },
  })).json();
  assert.equal(list.find((item) => item.id === reservation.id).ticketPriceHuf, 2500);
  assert.equal(list.find((item) => item.id === 'legacy').ticketPriceHuf, 3200);
  assert.equal(list.find((item) => item.id === 'legacy').priceLocked, false);
  const issue = (id, price) => postJson(`${baseUrl}/employee/reservations/${id}/issue`, {
    expectedTicketPriceHuf: price,
  }, adminCookie);
  assert.equal((await issue('legacy', 2500)).status, 409);
  const [first, second] = await Promise.all([issue(reservation.id, 2500), issue(reservation.id, 2500)]);
  assert.deepEqual([first.status, second.status].sort(), [201, 409]);
  const sold = await (first.status === 201 ? first : second).json();
  assert.equal(sold.transaction.total, 5000);
  assert.equal(sold.transaction.reservationId, reservation.id);
  assert.equal((await issue('legacy', 3200)).status, 201);
  const state = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  assert.equal(state.seats.find((seat) => seat.seatId === 'A1').status, 'sold');
  assert.equal(state.seats.find((seat) => seat.seatId === 'A1').blocked, true);
  assert.equal(state.seatActions.find((item) => item.id === reservation.id).status, 'issued');
  const logs = await (await fetch(`${baseUrl}/admin/bookings`, { headers: { Cookie: adminCookie } })).json();
  assert.equal(logs.filter((item) => item.channel === 'cashier' && item.status === 'sold').length, 2);
  assert.equal(logs.find((item) => item.id === reservation.id).status, 'issued');
});

function postJson(url, body, cookie) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}

test('local setup sets an existing administrator password without exposing it', { timeout: 10000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vigado-setup-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.copyFileSync(path.join(__dirname, 'setup-admin.cjs'), path.join(directory, 'setup-admin.cjs'));
  fs.copyFileSync(path.join(__dirname, 'passwords.cjs'), path.join(directory, 'passwords.cjs'));
  const database = path.join(directory, 'db.json');
  fs.writeFileSync(database, JSON.stringify({
    accounts: [{ id: 'existing', name: 'Existing', username: 'admin', role: 'admin', active: true }],
    movies: [{ id: 'kept' }],
  }));
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const script = "Object.defineProperty(process.stdin,'isTTY',{value:true}); process.stdin.setRawMode=()=>{}; process.argv=[process.execPath,process.argv[1],'admin']; require(process.argv[1]);";
  const child = spawn(process.execPath, ['-e', script, path.join(directory, 'setup-admin.cjs')], {
    env: { ...process.env, PORT: String(port) }, stdio: 'pipe',
  });
  const timer = setTimeout(() => child.kill(), 5000);
  t.after(() => clearTimeout(timer));
  let output = '';
  let replies = 0;
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
    if (replies === 0 && output.includes('karakter):')) {
      replies++;
      child.stdin.write('example-secure-password\r');
    } else if (replies === 1 && output.includes('Jelszó újra:')) {
      replies++;
      child.stdin.end('example-secure-password\r');
    }
  });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, output);
  assert.equal(replies, 2);
  assert.equal(output.includes('example-secure-password'), false);
  const saved = JSON.parse(fs.readFileSync(database, 'utf8'));
  assert.equal(saved.accounts[0].id, 'existing');
  assert.equal(saved.movies[0].id, 'kept');
  assert.equal(verifyPassword('example-secure-password', saved.accountCredentials[0].passwordHash), true);
});

test('login enforces roles, protects administrative data and invalidates sessions', async (t) => {
  const { baseUrl, databasePath, adminCookie } = await startTestServer(t);
  const call = (path, cookie, method = 'GET', body) => fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal((await call('/admin/accounts')).status, 401);
  assert.equal((await call('/admin/bookings')).status, 401);
  assert.equal((await call('/seat-blocks', undefined, 'POST', {})).status, 401);
  assert.equal((await call('/movie-prices/movie-001', undefined, 'PUT', { ticketPriceHuf: 10 })).status, 401);
  assert.equal((await call('/db', adminCookie)).status, 404);
  assert.equal((await call('/accountCredentials', adminCookie)).status, 404);
  assert.equal((await call('/seatActions', adminCookie)).status, 404);
  assert.equal((await call('/movies/movie-001/seatActions')).status, 404);
  assert.equal((await call('/movies?_embed=seatActions')).status, 404);

  const created = await call('/admin/accounts', adminCookie, 'POST', {
    name: 'Cashier', username: 'cashier', role: 'cashier',
  });
  const cashier = await created.json();
  assert.equal(created.status, 201);
  assert.equal((await postJson(`${baseUrl}/auth/login`, {
    username: 'cashier', password: 'cashier-password', area: 'employee',
  })).status, 401);
  assert.equal((await call(`/admin/accounts/${cashier.id}/password`, adminCookie, 'PUT', {
    password: 'cashier-password',
  })).status, 200);
  assert.equal((await postJson(`${baseUrl}/auth/login`, {
    username: 'cashier', password: 'cashier-password', area: 'admin',
  })).status, 401);
  const login = await postJson(`${baseUrl}/auth/login`, {
    username: 'CASHIER', password: 'cashier-password', area: 'employee',
  });
  assert.equal(login.status, 200);
  assert.match(login.headers.get('set-cookie'), /HttpOnly/);
  assert.match(login.headers.get('set-cookie'), /SameSite=Strict/);
  const cashierCookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('/auth/session', cashierCookie)).status, 200);
  assert.equal((await call('/admin/accounts', cashierCookie)).status, 403);
  assert.equal((await call('/admin/bookings', cashierCookie)).status, 403);
  assert.equal((await call('/settings/ticket-price', cashierCookie, 'PUT', { ticketPriceHuf: 5 })).status, 403);
  assert.equal((await call(`/admin/accounts/${cashier.id}/password`, adminCookie, 'PUT', {
    password: 'new-cashier-password',
  })).status, 200);
  assert.equal((await call('/auth/session', cashierCookie)).status, 401);
  assert.equal((await postJson(`${baseUrl}/auth/login`, {
    username: 'cashier', password: 'cashier-password', area: 'employee',
  })).status, 401);
  const renewedLogin = await postJson(`${baseUrl}/auth/login`, {
    username: 'cashier', password: 'new-cashier-password', area: 'employee',
  });
  assert.equal(renewedLogin.status, 200);
  const renewedCookie = renewedLogin.headers.get('set-cookie').split(';')[0];
  assert.equal((await call(`/admin/accounts/${cashier.id}`, adminCookie, 'PUT', {
    name: 'Cashier', username: 'cashier', role: 'admin',
  })).status, 200);
  assert.equal((await call('/admin/accounts', renewedCookie)).status, 200);
  assert.equal((await call(`/admin/accounts/${cashier.id}`, adminCookie, 'PUT', {
    name: 'Cashier', username: 'cashier', role: 'cashier',
  })).status, 200);
  assert.equal((await call('/admin/accounts', renewedCookie)).status, 403);
  assert.equal((await fetch(`${baseUrl}/admin/accounts`, {
    headers: { Cookie: adminCookie, Origin: 'http://malicious.example' },
  })).status, 403);
  assert.equal((await call(`/admin/accounts/${cashier.id}/active`, adminCookie, 'PATCH', { active: false })).status, 200);
  assert.equal((await call('/auth/session', renewedCookie)).status, 401);
  assert.equal((await postJson(`${baseUrl}/auth/login`, {
    username: 'cashier', password: 'new-cashier-password', area: 'employee',
  })).status, 401);
  const stored = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  assert.equal(JSON.stringify(stored).includes('cashier-password'), false);
  assert.equal((await call('/auth/logout', adminCookie, 'POST', {})).status, 204);
  assert.equal((await call('/admin/accounts', adminCookie)).status, 401);
});

test('accounts persist, validate unique usernames, support edits and reversible inactivation', async (t) => {
  const { baseUrl, databasePath, adminCookie } = await startTestServer(t);
  const request = (method, path, body) => fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify(body),
  });
  assert.equal((await (await fetch(`${baseUrl}/admin/accounts`, { headers: { Cookie: adminCookie } })).json()).length, 1);
  const created = await request('POST', '/admin/accounts', {
    name: ' Test User ', username: ' Test.User ', role: 'cashier',
  });
  assert.equal(created.status, 201);
  const account = await created.json();
  assert.deepEqual({ ...account, id: '<id>' }, {
    id: '<id>', name: 'Test User', username: 'Test.User', role: 'cashier', active: true,
  });
  assert.equal((await request('POST', '/admin/accounts', {
    name: 'Other', username: 'test.user', role: 'admin',
  })).status, 409);
  assert.equal((await request('POST', '/admin/accounts', {
    name: 'Other', username: 'valid.user', role: 'cashier', password: 'not-stored',
  })).status, 400);
  assert.equal((await request('POST', '/admin/accounts', {
    name: ' ', username: 'ab', role: 'unknown',
  })).status, 400);
  assert.equal((await request('PATCH', `/admin/accounts/${account.id}/active`, { active: false })).status, 200);
  const edited = await request('PUT', `/admin/accounts/${account.id}`, {
    name: 'Updated', username: 'TEST.USER', role: 'admin',
  });
  assert.equal(edited.status, 200);
  assert.equal((await edited.json()).active, false);
  assert.equal((await request('POST', '/admin/accounts', {
    name: 'Other', username: 'test.user', role: 'admin',
  })).status, 409);
  assert.equal((await request('PATCH', `/admin/accounts/${account.id}/active`, { active: 'true' })).status, 400);
  assert.equal((await request('PATCH', '/admin/accounts/missing/active', { active: true })).status, 404);
  assert.equal((await request('PUT', '/admin/accounts/missing', {
    name: 'Other', username: 'other', role: 'admin',
  })).status, 404);
  assert.equal((await request('PATCH', `/admin/accounts/${account.id}/active`, { active: true })).status, 200);
  assert.equal((await fetch(`${baseUrl}/accounts`)).status, 404);
  assert.equal((await request('POST', '/accounts', {
    name: 'Bypass', username: 'bypass', role: 'admin',
  })).status, 404);
  const saved = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  assert.deepEqual(saved.accounts[1], { ...account, name: 'Updated', username: 'TEST.USER', role: 'admin', active: true });
  const restartedServer = createApi(databasePath).listen(0, '127.0.0.1');
  await once(restartedServer, 'listening');
  t.after(() => new Promise((resolve, reject) =>
    restartedServer.close((error) => error ? reject(error) : resolve()),
  ));
  const restartUrl = `http://127.0.0.1:${restartedServer.address().port}`;
  const restartedLogin = await postJson(`${restartUrl}/auth/login`, { username: 'admin', password: adminPassword, area: 'admin' });
  const restored = await fetch(`${restartUrl}/admin/accounts`, {
    headers: { Cookie: restartedLogin.headers.get('set-cookie').split(';')[0] },
  });
  assert.deepEqual(await restored.json(), saved.accounts);
});

test('admin list includes reservations and payment attempts without duplicate purchases', async (t) => {
  let orderRef;
  const { baseUrl, adminCookie } = await startTestServer(t, {
    merchant,
    secretKey,
    fetchImpl: async (url, options) => {
      if (url.endsWith('/start')) {
        orderRef = JSON.parse(options.body).orderRef;
        return signedResponse({
          transactionId: 900001234,
          paymentUrl: 'https://sb-checkout.simplepay.hu/pay/demo',
        });
      }
      return signedResponse({ transactions: [{
        merchant, orderRef, transactionId: 900001234, total: 2500, status: 'FINISHED',
      }] });
    },
  });
  const reserve = (seatId, channel) => postJson(`${baseUrl}/seat-actions`, {
    movieId: 'movie-001', seatIds: [seatId], action: 'reserve', channel,
  });
  const legacy = await (await reserve('A1')).json();
  const current = await (await reserve('A2', 'online')).json();
  assert.equal((await reserve('A3', 'invalid')).status, 400);
  const response = await postJson(`${baseUrl}/payments`, {
    movieId: 'movie-001', seatIds: ['B1'], customerEmail: 'test@example.com', channel: 'online',
  });
  const payment = await response.json();
  let bookings = await (await fetch(`${baseUrl}/admin/bookings`, { headers: { Cookie: adminCookie } })).json();
  assert.equal(bookings.length, 3);
  assert.equal(bookings.find((item) => item.id === legacy.transaction.id).channel, null);
  assert.equal(bookings.find((item) => item.id === current.transaction.id).channel, 'online');
  assert.equal(bookings.find((item) => item.id === payment.orderRef).status, 'pending');
  assert.equal(bookings.find((item) => item.id === payment.orderRef).movieTitle, 'Test film');
  assert.equal(bookings.find((item) => item.id === payment.orderRef).channel, 'online');
  assert.equal('customerEmail' in bookings.find((item) => item.id === payment.orderRef), false);

  await fetch(`${baseUrl}/payments/${encodeURIComponent(payment.orderRef)}/status`);
  bookings = await (await fetch(`${baseUrl}/admin/bookings`, { headers: { Cookie: adminCookie } })).json();
  assert.equal(bookings.length, 3);
  assert.equal(bookings.find((item) => item.id === payment.orderRef).status, 'paid');
});

test('movie-specific prices persist and determine the payment total', async (t) => {
  let startPayload;
  const { baseUrl, databasePath, adminCookie } = await startTestServer(t, {
    merchant,
    secretKey,
    fetchImpl: async (url, options) => {
      startPayload = JSON.parse(options.body);
      return signedResponse({
        transactionId: 900001234,
        paymentUrl: 'https://sb-checkout.simplepay.hu/pay/demo',
      });
    },
  });
  const setPrice = (movieId, ticketPriceHuf) => fetch(`${baseUrl}/movie-prices/${movieId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ ticketPriceHuf }),
  });
  assert.equal((await setPrice('movie-001', 3200)).status, 200);
  assert.equal((await setPrice('movie-001', 0)).status, 400);
  assert.equal((await setPrice('missing', 3200)).status, 404);
  assert.deepEqual(await (await fetch(`${baseUrl}/movie-prices/movie-002`)).json(), {
    ticketPriceHuf: 2500,
  });

  const stalePrice = await postJson(`${baseUrl}/payments`, {
    movieId: 'movie-001',
    seatIds: ['A1', 'A2'],
    customerEmail: 'test@example.com',
    expectedTicketPriceHuf: 2500,
  });
  assert.equal(stalePrice.status, 409);
  assert.equal((await stalePrice.json()).code, 'PRICE_CHANGED');

  const response = await postJson(`${baseUrl}/payments`, {
    movieId: 'movie-001',
    seatIds: ['A1', 'A2'],
    customerEmail: 'test@example.com',
    expectedTicketPriceHuf: 3200,
  });
  assert.equal(response.status, 201);
  assert.equal(startPayload.total, 6400);
  assert.equal((await response.json()).total, 6400);
  const state = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  assert.equal(state.movies.find((movie) => movie.id === 'movie-001').ticketPriceHuf, 3200);
  assert.equal(state.settings.ticketPriceHuf, 2500);
});

test('seat blocks prevent new claims and preserve existing reservations and payments', async (t) => {
  let orderRef;
  const { baseUrl, databasePath, adminCookie } = await startTestServer(t, {
    merchant,
    secretKey,
    fetchImpl: async (url, options) => {
      if (url.endsWith('/start')) {
        orderRef = JSON.parse(options.body).orderRef;
        return signedResponse({
          transactionId: 900001234,
          paymentUrl: 'https://sb-checkout.simplepay.hu/pay/demo',
        });
      }
      return signedResponse({ transactions: [{
        merchant, orderRef, transactionId: 900001234, total: 2500, status: 'FINISHED',
      }] });
    },
  });
  const setBlock = (movieId, seatId, blocked) =>
    postJson(`${baseUrl}/seat-blocks`, { movieId, seatId, blocked }, adminCookie);
  const reserve = (movieId, seatId) =>
    postJson(`${baseUrl}/seat-actions`, { movieId, seatIds: [seatId], action: 'reserve' });
  const pay = (movieId, seatId) =>
    postJson(`${baseUrl}/payments`, { movieId, seatIds: [seatId], customerEmail: 'test@example.com' });

  assert.equal((await setBlock('movie-001', 'A1', true)).status, 200);
  assert.equal((await reserve('movie-001', 'A1')).status, 409);
  assert.equal((await pay('movie-001', 'A1')).status, 409);
  assert.equal((await reserve('movie-002', 'A1')).status, 201);
  assert.equal((await setBlock('movie-001', 'A1', false)).status, 200);
  assert.equal((await reserve('movie-001', 'A1')).status, 201);
  assert.equal((await setBlock('movie-001', 'A1', true)).status, 200);
  assert.equal((await setBlock('movie-001', 'A1', false)).status, 200);

  const started = await pay('movie-001', 'A2');
  assert.equal(started.status, 201);
  const payment = await started.json();
  assert.equal((await setBlock('movie-001', 'A2', true)).status, 200);
  const status = await fetch(`${baseUrl}/payments/${encodeURIComponent(payment.orderRef)}/status`);
  assert.equal((await status.json()).status, 'paid');
  assert.equal((await setBlock('movie-001', 'A2', false)).status, 200);
  assert.equal((await reserve('movie-001', 'A2')).status, 409);

  const state = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  const movieSeats = state.seats.filter((seat) => seat.movieId === 'movie-001');
  assert.equal(movieSeats.find((seat) => seat.seatId === 'A1').status, 'reserved');
  assert.equal(movieSeats.find((seat) => seat.seatId === 'A2').status, 'sold');
  assert.equal(movieSeats.find((seat) => seat.seatId === 'A2').blocked, false);
  assert.equal((await setBlock('movie-001', 'Z1', true)).status, 400);
  assert.equal((await setBlock('missing', 'A1', true)).status, 404);
});

test('seat reservations persist and reject a second claim', async (t) => {
  const { baseUrl, databasePath } = await startTestServer(t);

  const moviesResponse = await fetch(`${baseUrl}/movies`);
  assert.equal(moviesResponse.status, 200);
  assert.equal((await moviesResponse.json())[0].id, 'movie-001');

  const seatsResponse = await fetch(`${baseUrl}/seats?movieId=movie-001`);
  const seats = await seatsResponse.json();
  assert.equal(seats.length, 80);
  assert.ok(seats.every((seat) => seat.status === 'available'));

  const reserveSeat = () =>
    postJson(`${baseUrl}/seat-actions`, {
      movieId: 'movie-001',
      seatIds: ['A1'],
      action: 'reserve',
    });
  const simultaneousResults = await Promise.all([reserveSeat(), reserveSeat()]);
  assert.deepEqual(
    simultaneousResults.map((response) => response.status).sort(),
    [201, 409],
  );

  const directPurchaseResponse = await postJson(`${baseUrl}/seat-actions`, {
    movieId: 'movie-001',
    seatIds: ['A2'],
    action: 'purchase',
  });
  assert.equal(directPurchaseResponse.status, 400);

  const savedDatabase = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  assert.equal(savedDatabase.seats.find((seat) => seat.seatId === 'A1').status, 'reserved');
  assert.equal(savedDatabase.seats.find((seat) => seat.seatId === 'A2').status, 'available');
  assert.equal(savedDatabase.seatActions.length, 1);
});

test('SimplePay start and query use the configured price and only sell verified seats', async (t) => {
  let orderRef;
  const requests = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    assert.equal(options.headers.signature, createSignature(options.body, secretKey));

    if (url.endsWith('/start')) {
      orderRef = body.orderRef;
      return signedResponse({
        transactionId: 900001234,
        paymentUrl: 'https://sb-checkout.simplepay.hu/pay/demo',
        salt: 'provider-salt',
      });
    }

    assert.ok(url.endsWith('/query'));
    return signedResponse({
      transactions: [
        {
          merchant,
          orderRef,
          transactionId: '900001234',
          total: 6000,
          status: 'FINISHED',
        },
      ],
    });
  };
  const { baseUrl, databasePath, adminCookie } = await startTestServer(t, {
    merchant,
    secretKey,
    fetchImpl,
  });

  const settingsResponse = await fetch(`${baseUrl}/settings`);
  assert.deepEqual(await settingsResponse.json(), { ticketPriceHuf: 2500 });

  const priceResponse = await fetch(`${baseUrl}/settings/ticket-price`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ ticketPriceHuf: 3000 }),
  });
  assert.deepEqual(await priceResponse.json(), { ticketPriceHuf: 3000 });

  const startResponse = await postJson(`${baseUrl}/payments`, {
    movieId: 'movie-001',
    seatIds: ['A1', 'A2'],
    customerEmail: 'test@example.com',
  });
  const payment = await startResponse.json();
  assert.equal(startResponse.status, 201);
  assert.equal(payment.total, 6000);
  assert.equal(payment.currency, 'HUF');
  assert.match(payment.paymentUrl, /^https:\/\/sb-checkout\.simplepay\.hu\//);
  assert.equal(requests[0].body.total, 6000);
  assert.equal(requests[0].body.twoStep, false);

  const pendingDatabase = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  assert.equal(pendingDatabase.seats.find((seat) => seat.seatId === 'A1').status, 'payment_pending');
  assert.equal(pendingDatabase.seats.find((seat) => seat.seatId === 'A2').status, 'payment_pending');

  const statusResponse = await fetch(
    `${baseUrl}/payments/${encodeURIComponent(payment.orderRef)}/status`,
  );
  assert.deepEqual(await statusResponse.json(), {
    orderRef: payment.orderRef,
    status: 'paid',
  });
  assert.equal(requests[1].body.transactionIds[0], '900001234');

  const savedDatabase = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  assert.equal(savedDatabase.paymentOrders[0].status, 'paid');
  assert.equal(savedDatabase.seats.find((seat) => seat.seatId === 'A1').status, 'sold');
  assert.equal(savedDatabase.seats.find((seat) => seat.seatId === 'A2').status, 'sold');
  assert.equal(savedDatabase.seatActions[0].action, 'purchase');
});

test('SimplePay checkout rejects untrusted or non-HTTPS payment URLs', async (t) => {
  const paymentUrls = [
    'https://sb-checkout.simplepay.hu.example.com/pay/demo',
    'http://sb-checkout.simplepay.hu/pay/demo',
  ];
  const { baseUrl } = await startTestServer(t, {
    merchant,
    secretKey,
    fetchImpl: async () =>
      signedResponse({ transactionId: 900001234, paymentUrl: paymentUrls.shift() }),
  });

  for (const paymentUrl of paymentUrls.slice()) {
    const response = await postJson(`${baseUrl}/payments`, {
      movieId: 'movie-001',
      seatIds: ['A1'],
      customerEmail: 'test@example.com',
    });
    assert.equal(response.status, 502, paymentUrl);
    assert.equal((await response.json()).error, 'SimplePay returned an invalid payment URL or transaction ID.');
  }
});

test('SimplePay IPN requires a valid signature and acknowledges a verified payment', async (t) => {
  const fetchImpl = async () =>
    signedResponse({
      transactionId: '900001234',
      paymentUrl: 'https://sandbox.simplepay.hu/pay/demo',
      salt: 'provider-salt',
    });
  const { baseUrl, databasePath } = await startTestServer(t, {
    merchant,
    secretKey,
    fetchImpl,
  });

  const startResponse = await postJson(`${baseUrl}/payments`, {
    movieId: 'movie-001',
    seatIds: ['A1'],
    customerEmail: 'test@example.com',
  });
  const payment = await startResponse.json();

  const notification = JSON.stringify({
    salt: 'notification-salt',
    orderRef: payment.orderRef,
    method: 'CARD',
    merchant,
    transactionId: '900001234',
    status: 'FINISHED',
  });
  const ipnResponse = await fetch(`${baseUrl}/simplepay/ipn`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      signature: createSignature(notification, secretKey),
    },
    body: notification,
  });
  const acknowledgmentText = await ipnResponse.text();
  const acknowledgment = JSON.parse(acknowledgmentText);

  assert.equal(ipnResponse.status, 200);
  assert.equal(acknowledgment.status, 'FINISHED');
  assert.ok(acknowledgment.receiveDate);
  assert.equal(
    ipnResponse.headers.get('signature'),
    createSignature(acknowledgmentText, secretKey),
  );

  const savedDatabase = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  assert.equal(savedDatabase.seats.find((seat) => seat.seatId === 'A1').status, 'sold');
});

test('a verified NOTAUTHORIZED payment fails and releases its seats', async (t) => {
  let orderRef;
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/start')) {
      orderRef = JSON.parse(options.body).orderRef;
      return signedResponse({
        transactionId: 900001234,
        paymentUrl: 'https://sb-checkout.simplepay.hu/pay/demo',
      });
    }

    return signedResponse({
      transactions: [{
        merchant,
        orderRef,
        transactionId: 900001234,
        total: 2500,
        status: 'NOTAUTHORIZED',
      }],
    });
  };
  const { baseUrl, databasePath } = await startTestServer(t, {
    merchant,
    secretKey,
    fetchImpl,
  });
  const startResponse = await postJson(`${baseUrl}/payments`, {
    movieId: 'movie-001',
    seatIds: ['A1'],
    customerEmail: 'test@example.com',
  });
  assert.equal(startResponse.status, 201);
  const payment = await startResponse.json();
  const response = await fetch(`${baseUrl}/payments/${encodeURIComponent(payment.orderRef)}/status`);
  assert.equal((await response.json()).status, 'not_authorized');
  const savedDatabase = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  assert.equal(savedDatabase.seats.find((seat) => seat.seatId === 'A1').status, 'available');
  assert.equal(savedDatabase.paymentOrders[0].status, 'not_authorized');
});

test('expired checkouts release seats only after SimplePay reports TIMEOUT', async (t) => {
  let orderRef;
  let currentTime = Date.now();
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.endsWith('/start')) {
      orderRef = body.orderRef;
      return signedResponse({
        transactionId: '900001235',
        paymentUrl: 'https://sandbox.simplepay.hu/pay/demo',
        salt: 'provider-salt',
      });
    }

    return signedResponse({
      transactions: [
        {
          merchant,
          orderRef,
          transactionId: '900001235',
          total: 2500,
          status: 'TIMEOUT',
        },
      ],
    });
  };
  const { baseUrl, databasePath } = await startTestServer(t, {
    merchant,
    secretKey,
    fetchImpl,
    clock: () => currentTime,
  });

  const startResponse = await postJson(`${baseUrl}/payments`, {
    movieId: 'movie-001',
    seatIds: ['A1'],
    customerEmail: 'test@example.com',
  });
  assert.equal(startResponse.status, 201);

  let savedDatabase = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  assert.equal(savedDatabase.seats.find((seat) => seat.seatId === 'A1').status, 'payment_pending');

  currentTime += 11 * 60 * 1000;
  const seatsResponse = await fetch(`${baseUrl}/seats?movieId=movie-001`);
  const seats = await seatsResponse.json();
  assert.equal(seatsResponse.status, 200);
  assert.equal(seats.find((seat) => seat.seatId === 'A1').status, 'available');

  savedDatabase = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
  assert.equal(savedDatabase.paymentOrders[0].status, 'timeout');
});
