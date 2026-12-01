const {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} = require('node:crypto');
const path = require('node:path');
const express = require('express');
const jsonServer = require('json-server');
const { hashPassword, validPassword, verifyPassword } = require('./passwords.cjs');

const rowLabels = 'ABCDEFGH';
const defaultTicketPriceHuf = 2500;
const validSeatIds = new Set(
  Array.from(rowLabels, (row) =>
    Array.from({ length: 10 }, (_, index) => `${row}${index + 1}`),
  ).flat(),
);

function createSignature(body, secretKey) {
  return createHmac('sha384', secretKey).update(body, 'utf8').digest('base64');
}

function isValidSignature(body, receivedSignature, secretKey) {
  if (!receivedSignature) {
    return false;
  }

  const expected = Buffer.from(createSignature(body, secretKey));
  const received = Buffer.from(receivedSignature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

function formatApiTimestamp(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, '+00:00');
}

function createApi(
  databasePath = path.join(__dirname, 'db.json'),
  options = {},
) {
  const app = jsonServer.create();
  const router = jsonServer.router(databasePath);
  const db = router.db;
  const merchant = options.merchant || process.env.SIMPLEPAY_MERCHANT || 'PUBLICTESTHUF';
  const secretKey = options.secretKey ?? process.env.SIMPLEPAY_SECRET_KEY ?? '';
  const baseUrl = (options.baseUrl || 'https://sandbox.simplepay.hu/payment/v2').replace(/\/$/, '');
  const appOrigin = options.appOrigin || process.env.APP_ORIGIN || 'http://localhost:4200';
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const clock = options.clock || Date.now;
  const sessions = new Map();
  const loginAttempts = new Map();
  const dummyPasswordHash = hashPassword('not-a-real-password');

  const state = db.getState();
  let shouldWriteInitialState = false;
  if (!state.settings) {
    state.settings = { ticketPriceHuf: defaultTicketPriceHuf };
    shouldWriteInitialState = true;
  }
  if (!Array.isArray(state.seats)) {
    state.seats = [];
    shouldWriteInitialState = true;
  }
  if (!Array.isArray(state.seatActions)) {
    state.seatActions = [];
    shouldWriteInitialState = true;
  }
  if (!Array.isArray(state.paymentOrders)) {
    state.paymentOrders = [];
    shouldWriteInitialState = true;
  }
  if (state.accounts === undefined) {
    state.accounts = [];
    shouldWriteInitialState = true;
  } else if (!Array.isArray(state.accounts)) {
    throw new Error('The accounts collection must be an array.');
  }
  if (state.accountCredentials === undefined) {
    state.accountCredentials = [];
    shouldWriteInitialState = true;
  } else if (!Array.isArray(state.accountCredentials)) {
    throw new Error('The accountCredentials collection must be an array.');
  }
  if (shouldWriteInitialState) {
    db.write();
  }

  function getTicketPrice(movie) {
    const price = movie && movie.ticketPriceHuf !== undefined
      ? movie.ticketPriceHuf
      : db.get('settings.ticketPriceHuf').value();
    if (!Number.isSafeInteger(price) || price < 1 || price > 1000000) {
      throw new Error('Configured ticket price must be an integer between 1 and 1000000 HUF.');
    }
    return price;
  }

  function getSeatsForMovie(movieId) {
    const seats = db.get('seats').value() || [];
    const existingSeatIds = new Set(
      seats.filter((seat) => seat.movieId === movieId).map((seat) => seat.seatId),
    );
    const newSeats = Array.from(validSeatIds)
      .filter((seatId) => !existingSeatIds.has(seatId))
      .map((seatId) => ({
        id: `${movieId}-${seatId}`,
        movieId,
        seatId,
        status: 'available',
      }));

    if (newSeats.length > 0) {
      db.set('seats', [...seats, ...newSeats]).write();
    }

    return db
      .get('seats')
      .filter({ movieId })
      .value()
      .sort((left, right) => left.seatId.localeCompare(right.seatId, undefined, { numeric: true }));
  }

  function validSeatSelection(seatIds) {
    return Array.isArray(seatIds) &&
      seatIds.length > 0 &&
      seatIds.length <= validSeatIds.size &&
      seatIds.every((seatId) => typeof seatId === 'string' && validSeatIds.has(seatId)) &&
      new Set(seatIds).size === seatIds.length;
  }

  function getReservationPrice(reservation, movie) {
    if (reservation.ticketPriceHuf === undefined) {
      return { priceLocked: false, ticketPriceHuf: getTicketPrice(movie) };
    }
    if (!Number.isSafeInteger(reservation.ticketPriceHuf) || reservation.ticketPriceHuf < 1 || reservation.ticketPriceHuf > 1000000) {
      throw new Error('Stored reservation price is invalid.');
    }
    return { priceLocked: true, ticketPriceHuf: reservation.ticketPriceHuf };
  }

  function createSeatTransaction(movieId, seatIds, action, channel, ticketPriceHuf, operatorId) {
    const state = db.getState();
    const transaction = {
      id: randomUUID(),
      movieId,
      seatIds,
      action,
      status: action === 'reserve' ? 'reserved' : 'sold',
      ...(channel ? { channel } : {}),
      ...(operatorId ? { operatorId } : {}),
      ticketPriceHuf,
      total: ticketPriceHuf * seatIds.length,
      createdAt: new Date().toISOString(),
    };
    state.seats = state.seats.map((seat) =>
      seat.movieId === movieId && seatIds.includes(seat.seatId)
        ? {
            ...seat,
            status: transaction.status,
            ...(action === 'reserve' ? { reservationId: transaction.id } : {}),
          }
        : seat,
    );
    state.seatActions.push(transaction);
    db.write();
    return { transaction, seats: state.seats.filter((seat) => seat.movieId === movieId) };
  }

  function releaseOrderSeats(state, order) {
    state.seats = state.seats.map((seat) => {
      if (seat.paymentOrderRef !== order.orderRef) {
        return seat;
      }

      const { paymentOrderRef, ...releasedSeat } = seat;
      return { ...releasedSeat, status: 'available' };
    });
  }

  function applyPaymentStatus(orderRef, providerStatus, transactionId) {
    const currentState = db.getState();
    const order = currentState.paymentOrders.find((item) => item.orderRef === orderRef);
    if (!order) {
      return null;
    }

    if (
      transactionId !== undefined &&
      String(order.transactionId) !== String(transactionId)
    ) {
      throw new Error('Payment transaction ID does not match the stored order.');
    }

    if (order.status === 'paid') {
      return order;
    }

    order.providerStatus = providerStatus;

    if (providerStatus === 'FINISHED') {
      const orderSeats = currentState.seats.filter(
        (seat) =>
          seat.movieId === order.movieId &&
          order.seatIds.includes(seat.seatId) &&
          seat.paymentOrderRef === orderRef,
      );
      if (orderSeats.length !== order.seatIds.length) {
        order.status = 'conflict';
        db.write();
        return order;
      }

      currentState.seats = currentState.seats.map((seat) => {
        if (seat.paymentOrderRef !== orderRef) {
          return seat;
        }

        const { paymentOrderRef, ...soldSeat } = seat;
        return { ...soldSeat, status: 'sold' };
      });
      order.status = 'paid';
      currentState.seatActions.push({
        id: randomUUID(),
        movieId: order.movieId,
        seatIds: order.seatIds,
        action: 'purchase',
        status: 'sold',
        paymentOrderRef: orderRef,
        createdAt: new Date().toISOString(),
      });
    } else if (
      providerStatus === 'CANCELLED' ||
      providerStatus === 'TIMEOUT' ||
      providerStatus === 'NOTAUTHORIZED'
    ) {
      releaseOrderSeats(currentState, order);
      order.status = providerStatus === 'NOTAUTHORIZED' ? 'not_authorized' : providerStatus.toLowerCase();
    }

    db.write();
    return order;
  }

  async function callSimplePay(endpoint, payload) {
    if (!secretKey) {
      throw new Error('SimplePay sandbox credentials are not configured.');
    }

    const body = JSON.stringify(payload);
    const response = await fetchImpl(`${baseUrl}/${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        signature: createSignature(body, secretKey),
      },
      body,
    });
    const responseBody = await response.text();

    if (!isValidSignature(responseBody, response.headers.get('signature'), secretKey)) {
      throw new Error('SimplePay response signature is invalid.');
    }

    let responseData;
    try {
      responseData = JSON.parse(responseBody);
    } catch {
      throw new Error('SimplePay returned an invalid JSON response.');
    }

    if (!response.ok || responseData.errorCodes) {
      const error = new Error('SimplePay rejected the request.');
      error.providerErrorCodes = responseData.errorCodes || [];
      throw error;
    }

    return responseData;
  }

  async function queryAndApplyPaymentStatus(order) {
    const queryResponse = await callSimplePay('query', {
      salt: randomBytes(16).toString('hex'),
      merchant,
      transactionIds: [order.transactionId],
      sdkVersion: 'Vigado 1.0',
    });
    const transaction = (queryResponse.transactions || []).find(
      (item) => String(item.transactionId) === String(order.transactionId),
    );
    if (
      !transaction ||
      transaction.merchant !== merchant ||
      transaction.orderRef !== order.orderRef ||
      Number(transaction.total) !== order.total
    ) {
      throw new Error('SimplePay returned mismatched transaction data.');
    }

    return applyPaymentStatus(
      order.orderRef,
      transaction.status,
      transaction.transactionId,
    );
  }

  async function reconcileExpiredPayments() {
    const expiredOrders = db
      .get('paymentOrders')
      .filter(
        (order) =>
          order.status === 'pending' &&
          Number.isFinite(Date.parse(order.expiresAt)) &&
          Date.parse(order.expiresAt) <= clock(),
      )
      .value();

    for (const order of expiredOrders) {
      try {
        await queryAndApplyPaymentStatus(order);
      } catch (error) {
        console.error(
          `Could not reconcile expired SimplePay order ${order.orderRef}: ${error.message}`,
        );
      }
    }
  }

  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && origin !== appOrigin) {
      return res.status(403).json({ error: 'Origin not allowed.' });
    }
    next();
  });
  app.use(jsonServer.defaults());

  app.post(
    '/simplepay/ipn',
    express.raw({ type: 'application/json', limit: '32kb' }),
    (req, res) => {
      if (!secretKey) {
        return res.status(503).json({ error: 'SimplePay sandbox credentials are not configured.' });
      }

      if (!Buffer.isBuffer(req.body)) {
        return res.status(400).json({ error: 'Expected a JSON IPN body.' });
      }

      const rawBody = req.body.toString('utf8');
      if (!isValidSignature(rawBody, req.get('signature'), secretKey)) {
        return res.status(401).json({ error: 'Invalid SimplePay IPN signature.' });
      }

      let notification;
      try {
        notification = JSON.parse(rawBody);
      } catch {
        return res.status(400).json({ error: 'Invalid SimplePay IPN JSON.' });
      }

      if (notification.merchant !== merchant || typeof notification.orderRef !== 'string') {
        return res.status(400).json({ error: 'Invalid SimplePay IPN merchant or order reference.' });
      }

      try {
        const order = applyPaymentStatus(
          notification.orderRef,
          notification.status,
          notification.transactionId,
        );
        if (!order) {
          return res.status(404).json({ error: 'Payment order not found.' });
        }
      } catch {
        return res.status(409).json({ error: 'SimplePay IPN does not match the stored order.' });
      }

      const acknowledgment = JSON.stringify({
        ...notification,
        receiveDate: formatApiTimestamp(new Date()),
      });
      res
        .set('signature', createSignature(acknowledgment, secretKey))
        .type('application/json')
        .status(200)
        .send(acknowledgment);
    },
  );

  app.use(jsonServer.bodyParser);

  function getSession(req) {
    const match = /(?:^|;\s*)vigado_session=([a-f0-9]{64})(?:;|$)/.exec(req.get('cookie') || '');
    const session = match && sessions.get(match[1]);
    if (!session) {
      return null;
    }
    if (session.expiresAt <= clock()) {
      sessions.delete(match[1]);
      return null;
    }
    const account = db.get('accounts').find({ id: session.accountId }).value();
    return account && account.active ? account : null;
  }

  function requireAdmin(req, res, next) {
    res.set('Cache-Control', 'no-store');
    const account = getSession(req);
    if (!account) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (account.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator required.' });
    }
    next();
  }

  function requireEmployee(req, res, next) {
    res.set('Cache-Control', 'no-store');
    const account = getSession(req);
    if (!account) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!['admin', 'cashier'].includes(account.role)) {
      return res.status(403).json({ error: 'Employee access required.' });
    }
    next();
  }

  function invalidateSessions(accountId) {
    for (const [token, session] of sessions) {
      if (session.accountId === accountId) {
        sessions.delete(token);
      }
    }
  }

  app.post('/auth/login', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const now = clock();
    const ip = req.ip;
    const attempts = (loginAttempts.get(ip) || []).filter((time) => now - time < 10 * 60 * 1000);
    if (attempts.length >= 10) {
      loginAttempts.set(ip, attempts);
      return res.status(429).json({ error: 'Too many login attempts.' });
    }
    const { username, password, area } = req.body || {};
    if (typeof username !== 'string' || username.length > 40 || typeof password !== 'string' ||
        Buffer.byteLength(password, 'utf8') > 256 || !['admin', 'employee'].includes(area)) {
      return res.status(400).json({ error: 'Invalid login data.' });
    }
    const account = db.get('accounts').value().find(
      (item) => item.username.toLowerCase() === username.trim().toLowerCase(),
    );
    const credential = account && db.get('accountCredentials').find({ accountId: account.id }).value();
    const passwordMatches = verifyPassword(password, credential ? credential.passwordHash : dummyPasswordHash);
    if (!account || !account.active || !passwordMatches || (area === 'admin' && account.role !== 'admin')) {
      attempts.push(now);
      loginAttempts.set(ip, attempts);
      return res.status(401).json({ error: 'Invalid credentials or insufficient permissions.' });
    }
    loginAttempts.delete(ip);
    const oldToken = /(?:^|;\s*)vigado_session=([a-f0-9]{64})(?:;|$)/.exec(req.get('cookie') || '');
    if (oldToken) sessions.delete(oldToken[1]);
    const token = randomBytes(32).toString('hex');
    const maxAge = 8 * 60 * 60 * 1000;
    sessions.set(token, { accountId: account.id, expiresAt: now + maxAge });
    res.cookie('vigado_session', token, { httpOnly: true, sameSite: 'strict', maxAge, path: '/' });
    res.json({ name: account.name, role: account.role });
  });

  app.get('/auth/session', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const account = getSession(req);
    if (!account) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    res.json({ name: account.name, role: account.role });
  });

  app.post('/auth/logout', (req, res) => {
    const token = /(?:^|;\s*)vigado_session=([a-f0-9]{64})(?:;|$)/.exec(req.get('cookie') || '');
    if (token) sessions.delete(token[1]);
    res.clearCookie('vigado_session', { httpOnly: true, sameSite: 'strict', path: '/' });
    res.status(204).end();
  });

  app.use('/admin', requireAdmin);
  app.use('/employee', requireEmployee);
  app.use('/seat-blocks', requireAdmin);
  app.use('/movie-prices', (req, res, next) => req.method === 'GET' ? next() : requireAdmin(req, res, next));
  app.use('/settings', (req, res, next) => req.method === 'GET' ? next() : requireAdmin(req, res, next));
  app.use('/movies', (req, res, next) => req.method === 'GET' ? next() : requireAdmin(req, res, next));
  app.use('/movies', (req, res, next) => {
    if (req.method === 'GET' && (req.query._embed || req.query._expand || req.path.split('/').filter(Boolean).length > 1)) {
      return res.status(404).json({ error: 'Related resources are not available.' });
    }
    next();
  });
  app.use(['/db', '/accountCredentials', '/seatActions'], (req, res) =>
    res.status(404).json({ error: 'Resource not available.' }),
  );

  app.use('/seats', (req, res, next) => {
    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Seat states can only be changed through POST /seat-actions.' });
    }
    next();
  });

  app.get('/seats', async (req, res) => {
    const movieId = req.query.movieId;
    if (typeof movieId !== 'string' || movieId.length === 0) {
      return res.status(400).json({ error: 'movieId is required.' });
    }
    if (!db.get('movies').find({ id: movieId }).value()) {
      return res.status(404).json({ error: 'Movie not found.' });
    }
    await reconcileExpiredPayments();
    res.json(getSeatsForMovie(movieId));
  });

  app.get('/settings', (req, res) => {
    try {
      res.json({ ticketPriceHuf: getTicketPrice() });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put('/settings/ticket-price', (req, res) => {
    const ticketPriceHuf = req.body?.ticketPriceHuf;
    if (
      !Number.isSafeInteger(ticketPriceHuf) ||
      ticketPriceHuf < 1 ||
      ticketPriceHuf > 1000000
    ) {
      return res.status(400).json({
        error: 'ticketPriceHuf must be a whole number between 1 and 1000000.',
      });
    }

    const settings = db.get('settings').value();
    settings.ticketPriceHuf = ticketPriceHuf;
    db.write();
    res.json({ ticketPriceHuf });
  });

  app.use('/settings', (req, res, next) => {
    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Use PUT /settings/ticket-price to change the ticket price.' });
    }
    next();
  });

  app.get('/movie-prices/:movieId', (req, res) => {
    const movie = db.get('movies').find({ id: req.params.movieId }).value();
    if (!movie) {
      return res.status(404).json({ error: 'Movie not found.' });
    }
    try {
      res.json({ ticketPriceHuf: getTicketPrice(movie) });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put('/movie-prices/:movieId', (req, res) => {
    const movie = db.get('movies').find({ id: req.params.movieId }).value();
    if (!movie) {
      return res.status(404).json({ error: 'Movie not found.' });
    }
    const ticketPriceHuf = req.body?.ticketPriceHuf;
    if (!Number.isSafeInteger(ticketPriceHuf) || ticketPriceHuf < 1 || ticketPriceHuf > 1000000) {
      return res.status(400).json({
        error: 'ticketPriceHuf must be a whole number between 1 and 1000000.',
      });
    }
    movie.ticketPriceHuf = ticketPriceHuf;
    db.write();
    res.json({ ticketPriceHuf });
  });

  app.post('/seat-blocks', (req, res) => {
    const { movieId, seatId, blocked } = req.body || {};
    if (typeof movieId !== 'string' || !db.get('movies').find({ id: movieId }).value()) {
      return res.status(404).json({ error: 'Movie not found.' });
    }
    if (typeof seatId !== 'string' || !validSeatIds.has(seatId) || typeof blocked !== 'boolean') {
      return res.status(400).json({ error: 'A valid seatId and boolean blocked value are required.' });
    }
    const seat = getSeatsForMovie(movieId).find((item) => item.seatId === seatId);
    seat.blocked = blocked;
    db.write();
    res.json(seat);
  });

  app.get('/admin/accounts', (req, res) => {
    res.json(db.get('accounts').value());
  });

  function validateAccount(body, accounts, existingId) {
    if (
      !body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some((key) => !['name', 'username', 'role'].includes(key)) ||
      typeof body.name !== 'string' || body.name.trim().length < 1 || body.name.trim().length > 100 ||
      typeof body.username !== 'string' || !/^[a-zA-Z0-9._-]{3,40}$/.test(body.username.trim()) ||
      !['admin', 'cashier'].includes(body.role)
    ) {
      return { status: 400, error: 'Invalid account data.' };
    }

    const username = body.username.trim();
    if (accounts.some((account) =>
      account.id !== existingId && account.username.toLowerCase() === username.toLowerCase(),
    )) {
      return { status: 409, error: 'Username already exists.' };
    }
    return { name: body.name.trim(), username, role: body.role };
  }

  app.post('/admin/accounts', (req, res) => {
    const accounts = db.get('accounts').value();
    const result = validateAccount(req.body, accounts);
    if (result.error) {
      return res.status(result.status).json({ error: result.error });
    }
    const account = { id: randomUUID(), ...result, active: true };
    accounts.push(account);
    db.write();
    res.status(201).json(account);
  });

  app.put('/admin/accounts/:id/password', (req, res) => {
    const account = db.get('accounts').find({ id: req.params.id }).value();
    if (!account) {
      return res.status(404).json({ error: 'Account not found.' });
    }
    if (!req.body || Object.keys(req.body).length !== 1 || !validPassword(req.body.password)) {
      return res.status(400).json({ error: 'Password must be at least 12 characters and at most 256 UTF-8 bytes.' });
    }
    const credentials = db.get('accountCredentials').value();
    const credential = credentials.find((item) => item.accountId === account.id);
    const signedOut = getSession(req).id === account.id;
    const passwordHash = hashPassword(req.body.password);
    if (credential) {
      credential.passwordHash = passwordHash;
    } else {
      credentials.push({ accountId: account.id, passwordHash });
    }
    invalidateSessions(account.id);
    db.write();
    res.json({ signedOut });
  });

  app.put('/admin/accounts/:id', (req, res) => {
    const accounts = db.get('accounts').value();
    const account = accounts.find((item) => item.id === req.params.id);
    if (!account) {
      return res.status(404).json({ error: 'Account not found.' });
    }
    const result = validateAccount(req.body, accounts, account.id);
    if (result.error) {
      return res.status(result.status).json({ error: result.error });
    }
    Object.assign(account, result);
    db.write();
    res.json(account);
  });

  app.patch('/admin/accounts/:id/active', (req, res) => {
    const account = db.get('accounts').find({ id: req.params.id }).value();
    if (!account) {
      return res.status(404).json({ error: 'Account not found.' });
    }
    if (
      !req.body || typeof req.body !== 'object' || Array.isArray(req.body) ||
      Object.keys(req.body).length !== 1 || typeof req.body.active !== 'boolean'
    ) {
      return res.status(400).json({ error: 'A boolean active value is required.' });
    }
    account.active = req.body.active;
    if (!account.active) {
      invalidateSessions(account.id);
    }
    db.write();
    res.json(account);
  });

  app.use('/accounts', (req, res) =>
    res.status(404).json({ error: 'Use the account management endpoints.' }),
  );

  app.get('/admin/bookings', (req, res) => {
    const state = db.getState();
    const movies = new Map(state.movies.map((movie) => [movie.id, movie.title]));
    const orderRefs = new Set(state.paymentOrders.map((order) => order.orderRef));
    const actions = state.seatActions
      .filter((action) =>
        action.action === 'reserve' ||
        (action.action === 'purchase' && !orderRefs.has(action.paymentOrderRef)),
      )
      .map((action) => ({
        id: action.id,
        movieTitle: movies.get(action.movieId) ?? null,
        movieId: action.movieId,
        seatIds: action.seatIds,
        type: action.action,
        status: action.status,
        channel: action.channel ?? null,
        createdAt: action.createdAt,
      }));
    const orders = state.paymentOrders.map((order) => ({
      id: order.orderRef,
      movieTitle: movies.get(order.movieId) ?? null,
      movieId: order.movieId,
      seatIds: order.seatIds,
      type: 'purchase',
      status: order.status,
      channel: order.channel ?? null,
      createdAt: order.createdAt,
    }));
    res.json([...actions, ...orders].sort((a, b) =>
      (b.createdAt || '').localeCompare(a.createdAt || ''),
    ));
  });

  app.get('/employee/reservations', (req, res) => {
    const movieId = req.query.movieId;
    const movie = typeof movieId === 'string' && db.get('movies').find({ id: movieId }).value();
    if (!movie) {
      return res.status(404).json({ error: 'Movie not found.' });
    }
    try {
      const reservations = db.get('seatActions').value()
        .filter((item) => item.movieId === movieId && item.action === 'reserve' && item.status === 'reserved')
        .map((item) => {
          if (!validSeatSelection(item.seatIds)) throw new Error('Stored reservation seats are invalid.');
          const { priceLocked, ticketPriceHuf } = getReservationPrice(item, movie);
          return {
            id: item.id,
            seatIds: item.seatIds,
            ticketPriceHuf,
            total: ticketPriceHuf * item.seatIds.length,
            priceLocked,
          };
        });
      res.json(reservations);
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  });

  app.post('/employee/seat-actions', async (req, res) => {
    const { movieId, seatIds, action, expectedTicketPriceHuf } = req.body || {};
    if (typeof movieId !== 'string' || !validSeatSelection(seatIds) || !['reserve', 'purchase'].includes(action)) {
      return res.status(400).json({ error: 'A movie, valid seat IDs and a valid action are required.' });
    }
    const movie = db.get('movies').find({ id: movieId }).value();
    if (!movie) {
      return res.status(404).json({ error: 'Movie not found.' });
    }
    if (!Number.isSafeInteger(expectedTicketPriceHuf) || expectedTicketPriceHuf < 1) {
      return res.status(400).json({ error: 'expectedTicketPriceHuf is required.' });
    }
    await reconcileExpiredPayments();
    let ticketPriceHuf;
    try {
      ticketPriceHuf = getTicketPrice(movie);
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
    if (ticketPriceHuf !== expectedTicketPriceHuf) {
      return res.status(409).json({ error: 'Ticket price changed.', code: 'PRICE_CHANGED' });
    }
    const seats = new Map(getSeatsForMovie(movieId).map((seat) => [seat.seatId, seat]));
    const unavailableSeatIds = seatIds.filter((id) =>
      seats.get(id)?.status !== 'available' || seats.get(id)?.blocked === true,
    );
    if (unavailableSeatIds.length) {
      return res.status(409).json({ error: 'Seats are no longer available.', unavailableSeatIds });
    }
    const account = getSession(req);
    if (!account || !['admin', 'cashier'].includes(account.role)) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    res.status(201).json(createSeatTransaction(movieId, seatIds, action, 'cashier', ticketPriceHuf, account.id));
  });

  app.post('/employee/reservations/:id/issue', (req, res) => {
    const state = db.getState();
    const reservation = state.seatActions.find((item) => item.id === req.params.id && item.action === 'reserve');
    if (!reservation) {
      return res.status(404).json({ error: 'Reservation not found.' });
    }
    if (reservation.status !== 'reserved' || !validSeatSelection(reservation.seatIds)) {
      return res.status(409).json({ error: 'Reservation is no longer valid.', code: 'RESERVATION_CHANGED' });
    }
    const movie = state.movies.find((item) => item.id === reservation.movieId);
    if (!movie) {
      return res.status(404).json({ error: 'Movie not found.' });
    }
    if (!Number.isSafeInteger(req.body?.expectedTicketPriceHuf) || req.body.expectedTicketPriceHuf < 1) {
      return res.status(400).json({ error: 'expectedTicketPriceHuf is required.' });
    }
    let ticketPriceHuf;
    try {
      ticketPriceHuf = getReservationPrice(reservation, movie).ticketPriceHuf;
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
    if (ticketPriceHuf !== req.body.expectedTicketPriceHuf) {
      return res.status(409).json({ error: 'Ticket price changed.', code: 'PRICE_CHANGED' });
    }
    const movieSeats = new Map(state.seats.filter((seat) => seat.movieId === reservation.movieId)
      .map((seat) => [seat.seatId, seat]));
    const conflicts = reservation.seatIds.filter((seatId) => {
      const seat = movieSeats.get(seatId);
      return !seat || seat.status !== 'reserved' ||
        (seat.reservationId !== undefined && seat.reservationId !== reservation.id) ||
        state.seatActions.some((other) =>
          other.id !== reservation.id && other.action === 'reserve' && other.status === 'reserved' &&
          other.movieId === reservation.movieId && Array.isArray(other.seatIds) && other.seatIds.includes(seatId),
        );
    });
    if (conflicts.length) {
      return res.status(409).json({ error: 'Reservation seats cannot be verified.', code: 'RESERVATION_CHANGED' });
    }
    const sale = {
      id: randomUUID(),
      movieId: reservation.movieId,
      seatIds: [...reservation.seatIds],
      action: 'purchase',
      status: 'sold',
      channel: 'cashier',
      operatorId: getSession(req).id,
      reservationId: reservation.id,
      ticketPriceHuf,
      total: ticketPriceHuf * reservation.seatIds.length,
      createdAt: new Date().toISOString(),
    };
    reservation.status = 'issued';
    reservation.issuedSaleId = sale.id;
    state.seats = state.seats.map((seat) => {
      if (seat.movieId !== reservation.movieId || !reservation.seatIds.includes(seat.seatId)) return seat;
      const { reservationId, ...soldSeat } = seat;
      return { ...soldSeat, status: 'sold' };
    });
    state.seatActions.push(sale);
    db.write();
    res.status(201).json({ transaction: sale, seats: state.seats.filter((seat) => seat.movieId === reservation.movieId) });
  });

  app.post('/seat-actions', async (req, res) => {
    const { movieId, seatIds, action, channel, expectedTicketPriceHuf } = req.body || {};
    if (typeof movieId !== 'string' || movieId.length === 0) {
      return res.status(400).json({ error: 'movieId is required.' });
    }
    if (action !== 'reserve') {
      return res.status(400).json({ error: 'Only reserve actions are allowed. Purchases require SimplePay.' });
    }
    if (channel !== undefined && channel !== 'online') {
      return res.status(400).json({ error: 'Unsupported recording channel.' });
    }
    if (!validSeatSelection(seatIds)) {
      return res.status(400).json({ error: 'seatIds must contain unique valid seat IDs.' });
    }
    const movie = db.get('movies').find({ id: movieId }).value();
    if (!movie) {
      return res.status(404).json({ error: 'Movie not found.' });
    }

    await reconcileExpiredPayments();
    let ticketPriceHuf;
    try {
      ticketPriceHuf = getTicketPrice(movie);
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
    if (expectedTicketPriceHuf !== undefined) {
      if (!Number.isSafeInteger(expectedTicketPriceHuf) || expectedTicketPriceHuf < 1) {
        return res.status(400).json({ error: 'expectedTicketPriceHuf must be a positive whole number.' });
      }
      if (expectedTicketPriceHuf !== ticketPriceHuf) {
        return res.status(409).json({ error: 'Ticket price changed.', code: 'PRICE_CHANGED' });
      }
    }
    const movieSeats = getSeatsForMovie(movieId);
    const seatsById = new Map(movieSeats.map((seat) => [seat.seatId, seat]));
    const unavailableSeatIds = seatIds.filter(
      (seatId) => seatsById.get(seatId)?.status !== 'available' || seatsById.get(seatId)?.blocked === true,
    );
    if (unavailableSeatIds.length > 0) {
      return res.status(409).json({
        error: 'One or more selected seats are no longer available.',
        unavailableSeatIds,
      });
    }

    res.status(201).json(createSeatTransaction(movieId, seatIds, 'reserve', channel, ticketPriceHuf));
  });

  app.post('/payments', async (req, res) => {
    const { movieId, seatIds, customerEmail, expectedTicketPriceHuf, channel } = req.body || {};
    if (typeof movieId !== 'string' || movieId.length === 0) {
      return res.status(400).json({ error: 'movieId is required.' });
    }
    if (channel !== undefined && channel !== 'online') {
      return res.status(400).json({ error: 'Unsupported recording channel.' });
    }
    if (
      !Array.isArray(seatIds) ||
      seatIds.length === 0 ||
      seatIds.length > validSeatIds.size ||
      !seatIds.every((seatId) => typeof seatId === 'string' && validSeatIds.has(seatId)) ||
      new Set(seatIds).size !== seatIds.length
    ) {
      return res.status(400).json({ error: 'seatIds must contain unique valid seat IDs.' });
    }
    if (
      typeof customerEmail !== 'string' ||
      customerEmail.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)
    ) {
      return res.status(400).json({ error: 'A valid customerEmail is required.' });
    }
    const movie = db.get('movies').find({ id: movieId }).value();
    if (!movie) {
      return res.status(404).json({ error: 'Movie not found.' });
    }

    await reconcileExpiredPayments();
    let ticketPriceHuf;
    try {
      ticketPriceHuf = getTicketPrice(movie);
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
    if (expectedTicketPriceHuf !== undefined) {
      if (!Number.isSafeInteger(expectedTicketPriceHuf) || expectedTicketPriceHuf < 1) {
        return res.status(400).json({ error: 'expectedTicketPriceHuf must be a positive whole number.' });
      }
      if (expectedTicketPriceHuf !== ticketPriceHuf) {
        return res.status(409).json({ error: 'Ticket price changed.', code: 'PRICE_CHANGED' });
      }
    }
    const total = ticketPriceHuf * seatIds.length;
    if (!Number.isSafeInteger(total)) {
      return res.status(400).json({ error: 'The payment total is invalid.' });
    }

    const movieSeats = getSeatsForMovie(movieId);
    const seatsById = new Map(movieSeats.map((seat) => [seat.seatId, seat]));
    const unavailableSeatIds = seatIds.filter(
      (seatId) => seatsById.get(seatId)?.status !== 'available' || seatsById.get(seatId)?.blocked === true,
    );
    if (unavailableSeatIds.length > 0) {
      return res.status(409).json({
        error: 'One or more selected seats are no longer available.',
        unavailableSeatIds,
      });
    }

    const orderRef = `VIG-${randomUUID()}`;
    const expiresAt = new Date(clock() + 10 * 60 * 1000).toISOString();
    const order = {
      orderRef,
      movieId,
      seatIds,
      ticketPriceHuf,
      total,
      currency: 'HUF',
      status: 'starting',
      ...(channel === 'online' ? { channel } : {}),
      createdAt: new Date().toISOString(),
      expiresAt,
    };
    const state = db.getState();
    state.seats = state.seats.map((seat) =>
      seat.movieId === movieId && seatIds.includes(seat.seatId)
        ? { ...seat, status: 'payment_pending', paymentOrderRef: orderRef }
        : seat,
    );
    state.paymentOrders.push(order);
    db.write();

    try {
      const returnUrl = new URL('/seats', appOrigin);
      returnUrl.searchParams.set('movieId', movieId);
      returnUrl.searchParams.set('movieTitle', movie.title);
      returnUrl.searchParams.set('orderRef', orderRef);
      const paymentResponse = await callSimplePay('start', {
        salt: randomBytes(16).toString('hex'),
        merchant,
        orderRef,
        currency: 'HUF',
        customerEmail,
        language: 'HU',
        sdkVersion: 'Vigado 1.0',
        methods: ['CARD'],
        twoStep: false,
        total,
        timeout: formatApiTimestamp(new Date(clock() + 10 * 60 * 1000)),
        url: returnUrl.toString(),
        maySelectInvoice: true,
      });
      const paymentUrl = new URL(paymentResponse.paymentUrl);
      if (
        paymentResponse.transactionId === undefined ||
        paymentUrl.protocol !== 'https:' ||
        !['sandbox.simplepay.hu', 'sb-checkout.simplepay.hu'].includes(paymentUrl.hostname)
      ) {
        throw new Error('SimplePay returned an invalid payment URL or transaction ID.');
      }

      const currentState = db.getState();
      const savedOrder = currentState.paymentOrders.find(
        (item) => item.orderRef === orderRef,
      );
      savedOrder.status = 'pending';
      savedOrder.transactionId = String(paymentResponse.transactionId);
      db.write();

      res.status(201).json({
        orderRef,
        paymentUrl: paymentUrl.toString(),
        total,
        currency: 'HUF',
      });
    } catch (error) {
      const currentState = db.getState();
      const failedOrder = currentState.paymentOrders.find(
        (item) => item.orderRef === orderRef,
      );
      if (failedOrder) {
        failedOrder.status = 'failed';
        releaseOrderSeats(currentState, failedOrder);
        db.write();
      }
      res.status(502).json({
        error: error.message,
        providerErrorCodes: error.providerErrorCodes || [],
      });
    }
  });

  app.get('/payments/:orderRef/status', async (req, res) => {
    const order = db
      .get('paymentOrders')
      .find({ orderRef: req.params.orderRef })
      .value();
    if (!order) {
      return res.status(404).json({ error: 'Payment order not found.' });
    }
    if (order.status !== 'pending') {
      return res.json({ orderRef: order.orderRef, status: order.status });
    }

    try {
      const updatedOrder = await queryAndApplyPaymentStatus(order);
      res.json({ orderRef: order.orderRef, status: updatedOrder.status });
    } catch (error) {
      res.status(502).json({ error: error.message });
    }
  });

  app.use('/paymentOrders', (req, res) =>
    res.status(404).json({ error: 'Payment orders are only accessible through payment endpoints.' }),
  );

  app.use((req, res, next) => {
    if (req.path.split('/').filter(Boolean).length > 2 || req.query._embed || req.query._expand) {
      return res.status(404).json({ error: 'Related resources are not available.' });
    }
    next();
  });

  app.use(router);

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  createApi().listen(port, '127.0.0.1', () => {
    console.log(`Vigado API listening on http://localhost:${port}`);
  });
}

module.exports = { createApi, createSignature };
