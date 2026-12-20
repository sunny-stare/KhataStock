const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const stagingApp = require('../scripts/razorpay-staging');

test('staging serves only the synthetic webhook and protected reconciliation endpoints', async t => {
  const secret = 'unique-razorpay-webhook-test-secret';
  const token = 'a'.repeat(64);
  const env = {
    KHATASTOCK_RAZORPAY_TEST_WEBHOOK_SECRET: secret,
    KHATASTOCK_RAZORPAY_TEST_ORDER_ID: 'order_test',
    KHATASTOCK_RAZORPAY_TEST_SALE_ID: '1001',
    KHATASTOCK_REHEARSAL_TOKEN: token
  };
  assert.throws(() => stagingApp({ ...env, KHATASTOCK_REHEARSAL_TOKEN: '' }), /64-hex rehearsal token/);
  const server = stagingApp(env).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = 'http://127.0.0.1:' + server.address().port;
  const authorization = { Authorization: 'Bearer ' + token };
  const state = () => fetch(url + '/rehearsal/state', { headers: authorization }).then(response => response.json());
  const replay = kind => fetch(url + '/rehearsal/replay/' + kind, { method: 'POST', headers: authorization });
  for (const route of ['/', '/api/orders', '/orders/1001/invoice']) assert.equal((await fetch(url + route)).status, 404);
  assert.equal((await fetch(url + '/healthz')).status, 204);
  assert.equal((await fetch(url + '/rehearsal/state')).status, 401);
  assert.equal((await fetch(url + '/rehearsal/replay/capture', { method: 'POST' })).status, 401);
  assert.deepEqual(await state(), { id: 1001, totalPaise: 10500 });
  assert.equal((await replay('capture')).status, 404);

  async function deliver(event, key, entity, sign = true) {
    const body = JSON.stringify({ event, payload: { [key]: { entity } } }, null, 2);
    return fetch(url + '/webhooks/razorpay/test', {
      method: 'POST', body,
      headers: {
        'Content-Type': 'application/json',
        ...(sign && { 'X-Razorpay-Signature': createHmac('sha256', secret).update(body).digest('hex') })
      }
    });
  }
  const capture = { id: 'pay_test', order_id: 'order_test', status: 'captured', currency: 'INR', amount: 10500 };
  assert.equal((await deliver('payment.captured', 'payment', capture, false)).status, 401);
  assert.equal((await replay('capture')).status, 404);
  const first = await deliver('payment.captured', 'payment', capture);
  assert.equal((await first.json()).result, 'recorded');
  const refund = { id: 'rfnd_test', payment_id: 'pay_test', status: 'processed', currency: 'INR', amount: 10500 };
  const second = await deliver('refund.processed', 'refund', refund);
  assert.equal((await second.json()).result, 'recorded');

  const before = await state();
  assert.equal(before.sandboxPayment.amountPaise, 10500);
  assert.equal(before.sandboxRefund.amountPaise, 10500);
  assert.equal((await (await replay('capture')).json()).result, 'duplicate');
  assert.equal((await (await replay('refund')).json()).result, 'duplicate');
  assert.deepEqual(await state(), before);
});
