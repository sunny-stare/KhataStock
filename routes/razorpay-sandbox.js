const express = require('express');
const { createHmac, timingSafeEqual } = require('node:crypto');
const orders = require('../lib/orders');
const { reply } = require('../lib/repository-route');

function sandboxSettings(env) {
  const { KHATASTOCK_RAZORPAY_TEST_WEBHOOK_SECRET: secret,
    KHATASTOCK_RAZORPAY_TEST_ORDER_ID: providerOrderId,
    KHATASTOCK_RAZORPAY_TEST_SALE_ID: saleId } = env;
  if (!secret && !providerOrderId && !saleId) return null;
  if (!secret || !/^order_[A-Za-z0-9]{1,64}$/.test(providerOrderId || '') ||
      !/^[1-9][0-9]*$/.test(saleId || '') || !Number.isSafeInteger(Number(saleId))) {
    throw new Error('Configure all three Razorpay test webhook settings');
  }
  return { secret, providerOrderId, saleId: Number(saleId) };
}

function recordCapture(db, settings, payment) {
  const order = orders.get(db, settings.saleId);
  const current = order?.sandboxPayment;
  let value;
  if (current?.paymentId === payment.id && current.amountPaise === payment.amount) {
    value = reply(200, { result: 'duplicate', payment: current });
  } else if (current) {
    value = reply(409, { error: 'Sale already has a recorded capture' });
  } else if (!order || order.status === 'cancelled' || order.paymentMode !== 'upi' ||
             Math.round(order.total * 100) !== payment.amount) {
    value = reply(409, { error: 'Capture does not match an eligible demo sale' });
  } else {
    order.sandboxPayment = {
      provider: 'razorpay',
      mode: 'test',
      providerOrderId: payment.order_id,
      paymentId: payment.id,
      amountPaise: payment.amount,
      currency: payment.currency
    };
    return { commit: true, value: reply(200, { result: 'recorded', payment: order.sandboxPayment }) };
  }
  return { commit: false, value };
}

function mountSandboxWebhook(app, settings) {
  app.post('/webhooks/razorpay/test', express.raw({ type: 'application/json', limit: '32kb', inflate: false }),
    async function (req, res, next) {
      if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Expected application/json' });
      const signature = req.get('X-Razorpay-Signature') || '';
      const expected = createHmac('sha256', settings.secret).update(req.body).digest();
      if (!/^[a-f0-9]{64}$/i.test(signature) || !timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
        return res.status(401).json({ error: 'Invalid webhook signature' });
      }

      let event;
      try {
        event = JSON.parse(req.body.toString('utf8'));
      } catch {
        return res.status(400).json({ error: 'Invalid webhook JSON' });
      }
      if (typeof event?.event !== 'string') return res.status(400).json({ error: 'Missing event type' });
      if (event.event !== 'payment.captured') return res.json({ result: 'ignored' });
      const payment = event.payload?.payment?.entity;
      if (typeof payment?.id !== 'string' || !/^pay_[A-Za-z0-9]{1,64}$/.test(payment.id) ||
          payment.status !== 'captured' || payment.currency !== 'INR' ||
          !Number.isSafeInteger(payment.amount) || payment.amount <= 0) {
        return res.status(400).json({ error: 'Invalid captured payment' });
      }
      if (payment.order_id !== settings.providerOrderId) {
        return res.status(409).json({ error: 'Capture does not match the configured Razorpay test order' });
      }

      try {
        const { status, body } = await req.app.locals.repository.transact(db => recordCapture(db, settings, payment));
        res.status(status).json(body);
      } catch (error) {
        next(error);
      }
    });
}

module.exports = { sandboxSettings, mountSandboxWebhook };
