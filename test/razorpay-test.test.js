const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');

test('reconciles signed Razorpay test captures to exactly one demo payment', async t => {
  process.argv.push('--demo');
  const secret = 'synthetic-test-webhook-secret';
  process.env.KHATASTOCK_RAZORPAY_TEST_WEBHOOK_SECRET = secret;
  process.env.KHATASTOCK_RAZORPAY_TEST_ORDER_ID = 'order_fixture';
  process.env.KHATASTOCK_RAZORPAY_TEST_SALE_ID = '1001';
  const { createApp } = require('../server');
  const store = require('../lib/store');
  const server = createApp(undefined, null, null).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;

  const orderResponse = await fetch(origin + '/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: [{ id: 1, qty: 1 }], paymentMode: 'upi' })
  });
  assert.equal(orderResponse.status, 201);
  const sale = await orderResponse.json();
  assert.equal(sale.id, 1001);
  assert.equal(sale.total, 105);

  const capture = {
    id: 'pay_fixture',
    order_id: 'order_fixture',
    amount: 10500,
    currency: 'INR',
    status: 'captured'
  };

  async function deliver({ fields, event = 'payment.captured', tamper = false, eventId = 'evt_first' } = {}) {
    const body = JSON.stringify({ event, payload: { payment: { entity: { ...capture, ...fields } } } }, null, 2);
    const signature = createHmac('sha256', secret).update(body).digest('hex');
    const response = await fetch(origin + '/webhooks/razorpay/test', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Razorpay-Signature': signature,
        'X-Razorpay-Event-Id': eventId
      },
      body: tamper ? body + '\n' : body
    });
    return { status: response.status, body: await response.json() };
  }

  const before = store.read();
  assert.equal((await deliver({ tamper: true })).status, 401);
  assert.equal((await deliver({ fields: { order_id: 'order_other' } })).status, 409);
  assert.equal((await deliver({ fields: { amount: 10501 } })).status, 409);
  assert.equal((await deliver({ fields: { currency: 'USD' } })).status, 400);
  assert.equal((await deliver({ event: 'payment.authorized' })).body.result, 'ignored');
  assert.deepEqual(store.read(), before);

  const responses = await Promise.all([deliver(), deliver()]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  assert.deepEqual(responses.map(response => response.body.result).sort(), ['duplicate', 'recorded']);
  assert.equal((await deliver({ eventId: 'evt_retry' })).body.result, 'duplicate');
  assert.equal((await deliver({ fields: { id: 'pay_another' } })).status, 409);

  const after = store.read();
  const expected = {
    provider: 'razorpay', mode: 'test', providerOrderId: 'order_fixture',
    paymentId: 'pay_fixture', amountPaise: 10500, currency: 'INR'
  };
  assert.deepEqual(after.orders[0].sandboxPayment, expected);
  assert.deepEqual(after, { ...before, orders: [{ ...before.orders[0], sandboxPayment: expected }] });
  const saleResponse = await fetch(origin + '/api/orders/1001');
  assert.deepEqual((await saleResponse.json()).sandboxPayment, expected);

  async function refund(fields = {}, event = 'refund.processed') {
    const entity = { id: 'rfnd_fixture', payment_id: capture.id, amount: 10500, currency: 'INR', status: 'processed', ...fields };
    const body = JSON.stringify({ event, payload: { refund: { entity } } });
    return fetch(origin + '/webhooks/razorpay/test', {
      method: 'POST', body,
      headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': createHmac('sha256', secret).update(body).digest('hex') }
    });
  }

  async function returnSale() {
    return fetch(origin + '/api/orders/1001/return', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Opened', restock: false })
    });
  }

  assert.equal((await returnSale()).status, 409);
  assert.equal((await fetch(origin + '/api/sale-returns/1/specimen')).status, 404);
  assert.equal((await refund({ payment_id: 'pay_other' })).status, 409);
  assert.equal((await refund({ amount: 10499 })).status, 409);
  assert.equal((await (await refund({}, 'refund.created')).json()).result, 'ignored');
  assert.deepEqual(store.read(), after);
  assert.equal((await (await refund()).json()).result, 'recorded');
  assert.equal((await (await refund()).json()).result, 'duplicate');
  assert.equal((await refund({ id: 'rfnd_other' })).status, 409);
  const returnResponse = await returnSale();
  assert.equal(returnResponse.status, 201);
  assert.equal((await returnResponse.json()).providerRefundId, 'rfnd_fixture');
  const specimen = await fetch(origin + '/api/sale-returns/1/specimen');
  assert.equal(specimen.status, 200);
  const printed = await specimen.text();
  assert.match(printed, /Credit note specimen/);
  assert.match(printed, /No GST filing or tax adjustment/);
  assert.match(printed, /href="\/orders\/1001\/invoice"/);
  assert.match(printed, /Verified Razorpay Test Mode refund rfnd_fixture/);
  assert.match(printed, /105\.00/);
  assert.equal(store.read().products[0].stock, after.products[0].stock);
});
