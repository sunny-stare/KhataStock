const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { test } = require('node:test');
const { createHandler } = require('../scripts/razorpay-lambda');

test('persistent staging preserves one payment and refund across separate Lambda handlers', async () => {
  const secret = 'synthetic-lambda-signature-fixture';
  const env = {
    KHATASTOCK_RAZORPAY_TEST_WEBHOOK_SECRET: secret,
    KHATASTOCK_RAZORPAY_TEST_ORDER_ID: 'order_staging',
    KHATASTOCK_RAZORPAY_TEST_SALE_ID: '1001'
  };
  const rows = new Map();
  const storage = {
    async get(id) { return structuredClone(rows.get(id)); },
    async put(id, version, record) {
      if ((rows.get(id)?.version ?? 0) !== version) return false;
      rows.set(id, structuredClone(record));
      return true;
    }
  };
  const capture = { id: 'pay_staging', order_id: 'order_staging', amount: 10500, currency: 'INR', status: 'captured' };
  const refund = { id: 'rfnd_staging', payment_id: 'pay_staging', amount: 10500, currency: 'INR', status: 'processed' };

  function request(event, key, entity) {
    const body = JSON.stringify({ event, payload: { [key]: { entity } } }, null, 2);
    return {
      rawPath: '/webhooks/razorpay/test',
      requestContext: { http: { method: 'POST' } },
      headers: {
        'content-type': 'application/json',
        'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex')
      },
      isBase64Encoded: true,
      body: Buffer.from(body).toString('base64')
    };
  }
  const record = request('payment.captured', 'payment', capture);
  const refundRecord = request('refund.processed', 'refund', refund);
  const first = createHandler(env, storage);
  assert.equal((await first({ ...record, rawPath: '/api/orders' })).statusCode, 404);
  assert.equal((await first({ ...record, headers: {} })).statusCode, 415);
  assert.equal((await first({ ...record, headers: { 'content-type': 'application/json' } })).statusCode, 401);
  assert.equal((await first(refundRecord)).statusCode, 409);
  assert.equal(rows.size, 0);
  const attempts = await Promise.all([first(record), createHandler(env, storage)(record)]);
  assert.deepEqual(attempts.map(result => JSON.parse(result.body).result).sort(), ['duplicate', 'recorded']);
  const refunds = await Promise.all([first(refundRecord), createHandler(env, storage)(refundRecord)]);
  assert.deepEqual(refunds.map(result => JSON.parse(result.body).result).sort(), ['duplicate', 'recorded']);
  assert.equal(rows.get('order_staging').version, 2);
  assert.equal(rows.get('order_staging').sandboxRefund.amountPaise, 10500);
});
