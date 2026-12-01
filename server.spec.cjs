const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { createApi, createSignature } = require('./server.cjs');

const merchant = 'TESTMERCHANT';
const secretKey = 'test-secret-key';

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
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vigado-api-'));
  const databasePath = path.join(directory, 'db.json');
  fs.writeFileSync(
    databasePath,
    JSON.stringify({
      movies: [{ id: 'movie-001', title: 'Test film' }],
      seats: [],
      seatActions: [],
      settings: { ticketPriceHuf: 2500 },
      paymentOrders: [],
    }),
  );

  const server = createApi(databasePath, options).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();

  t.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    fs.rmSync(directory, { recursive: true, force: true });
  });

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    databasePath,
  };
}

function postJson(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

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
  const { baseUrl, databasePath } = await startTestServer(t, {
    merchant,
    secretKey,
    fetchImpl,
  });

  const settingsResponse = await fetch(`${baseUrl}/settings`);
  assert.deepEqual(await settingsResponse.json(), { ticketPriceHuf: 2500 });

  const priceResponse = await fetch(`${baseUrl}/settings/ticket-price`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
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
