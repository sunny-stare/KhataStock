const express = require('express');
const { timingSafeEqual } = require('node:crypto');
const fixture = require('../fixtures/demo.json');
const inventory = require('../lib/inventory');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const { sandboxSettings, mountSandboxWebhook, receiveSandboxEvent } = require('../routes/razorpay-sandbox');

function stagingApp(env) {
  const settings = sandboxSettings(env);
  const token = env.KHATASTOCK_REHEARSAL_TOKEN || '';
  if (!settings || settings.saleId !== fixture.nextOrderId || !/^[a-f0-9]{64}$/i.test(token) ||
      token === settings.secret) {
    throw new Error('Configure the Razorpay test order, demo sale 1001, and a separate 64-hex rehearsal token');
  }

  let state = structuredClone(fixture);
  const { items } = inventory.resolveItems(state.products, [{ id: 1, qty: 1 }]);
  const totals = pricing.computeTotals(items);
  if (totals.total !== 105 || !inventory.check(state.products, items).ok) {
    throw new Error('Expected one sellable demo rice bag priced at INR 105');
  }
  inventory.reserve(state.products, items);
  orders.add(state, { items, totals, paymentMode: 'upi' });

  const app = express();
  const deliveries = new Map();
  const repository = {
    transact(change) {
      const snapshot = structuredClone(state);
      const { commit, value } = change(snapshot);
      if (commit) state = snapshot;
      return value;
    }
  };
  app.locals.repository = repository;
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });

  mountSandboxWebhook(app, settings, (result, rawBody, signature) => {
    const resource = result.payment ? 'capture' : 'refund';
    deliveries.set(resource, { rawBody, signature });
    console.log('Verified Razorpay Test Mode ' + resource + ' recorded');
  });

  app.get('/healthz', (req, res) => res.sendStatus(204));
  app.use('/rehearsal', (req, res, next) => {
    const candidate = /^Bearer ([a-f0-9]{64})$/i.exec(req.get('Authorization') || '')?.[1];
    if (!candidate || !timingSafeEqual(Buffer.from(token), Buffer.from(candidate))) {
      return res.sendStatus(401);
    }
    next();
  });
  app.get('/rehearsal/state', (req, res) => {
    const { id, total, sandboxPayment, sandboxRefund } = orders.get(state, settings.saleId);
    res.json({ id, totalPaise: Math.round(total * 100), sandboxPayment, sandboxRefund });
  });
  app.post('/rehearsal/replay/:kind', async (req, res, next) => {
    const signed = deliveries.get(req.params.kind);
    if (!signed) return res.status(404).json({ error: 'No original signed delivery for this event' });
    try {
      const result = await receiveSandboxEvent(repository, settings, signed.rawBody, signed.signature);
      res.status(result.status).json(result.body);
    } catch (error) {
      next(error);
    }
  });
  app.use((error, req, res, next) => {
    const status = error.status === 413 || error.status === 415 ? error.status : 500;
    res.status(status).json({ error: status === 500 ? 'Rehearsal request failed' : 'Invalid webhook request body' });
  });
  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 10000);
  stagingApp(process.env).listen(port, '0.0.0.0', () => {
    console.log('Synthetic Razorpay staging receiver listening on port ' + port);
  });
}

module.exports = stagingApp;
