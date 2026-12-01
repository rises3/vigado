const {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} = require('node:crypto');
const path = require('node:path');
const express = require('express');
const jsonServer = require('json-server');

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
  if (shouldWriteInitialState) {
    db.write();
  }

  function getTicketPrice() {
    const price = db.get('settings.ticketPriceHuf').value();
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

  app.post('/seat-actions', async (req, res) => {
    const { movieId, seatIds, action } = req.body || {};
    if (typeof movieId !== 'string' || movieId.length === 0) {
      return res.status(400).json({ error: 'movieId is required.' });
    }
    if (action !== 'reserve') {
      return res.status(400).json({ error: 'Only reserve actions are allowed. Purchases require SimplePay.' });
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
    if (!db.get('movies').find({ id: movieId }).value()) {
      return res.status(404).json({ error: 'Movie not found.' });
    }

    await reconcileExpiredPayments();
    const movieSeats = getSeatsForMovie(movieId);
    const seatsById = new Map(movieSeats.map((seat) => [seat.seatId, seat]));
    const unavailableSeatIds = seatIds.filter(
      (seatId) => seatsById.get(seatId)?.status !== 'available',
    );
    if (unavailableSeatIds.length > 0) {
      return res.status(409).json({
        error: 'One or more selected seats are no longer available.',
        unavailableSeatIds,
      });
    }

    // Keep checking and writing synchronous so requests cannot claim the same seat concurrently.
    const state = db.getState();
    const updatedSeats = state.seats.map((seat) =>
      seat.movieId === movieId && seatIds.includes(seat.seatId)
        ? { ...seat, status: 'reserved' }
        : seat,
    );
    const transaction = {
      id: randomUUID(),
      movieId,
      seatIds,
      action: 'reserve',
      status: 'reserved',
      createdAt: new Date().toISOString(),
    };
    state.seats = updatedSeats;
    state.seatActions.push(transaction);
    db.write();

    res.status(201).json({
      transaction,
      seats: updatedSeats.filter((seat) => seat.movieId === movieId),
    });
  });

  app.post('/payments', async (req, res) => {
    const { movieId, seatIds, customerEmail } = req.body || {};
    if (typeof movieId !== 'string' || movieId.length === 0) {
      return res.status(400).json({ error: 'movieId is required.' });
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

    let ticketPriceHuf;
    try {
      ticketPriceHuf = getTicketPrice();
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
    const total = ticketPriceHuf * seatIds.length;
    if (!Number.isSafeInteger(total)) {
      return res.status(400).json({ error: 'The payment total is invalid.' });
    }

    await reconcileExpiredPayments();
    const movieSeats = getSeatsForMovie(movieId);
    const seatsById = new Map(movieSeats.map((seat) => [seat.seatId, seat]));
    const unavailableSeatIds = seatIds.filter(
      (seatId) => seatsById.get(seatId)?.status !== 'available',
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

  app.use(router);

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  createApi().listen(port, () => {
    console.log(`Vigado API listening on http://localhost:${port}`);
  });
}

module.exports = { createApi, createSignature };
