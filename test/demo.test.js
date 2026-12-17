const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { isDeepStrictEqual } = require('node:util');
const fixture = require('../fixtures/demo.json');

function httpClient(base) {
  return (path, options) => fetch(base + path, { ...options, signal: AbortSignal.timeout(5000) });
}

async function post(request, path, body, status, key) {
  const response = await request('/api' + path, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }) }
  });
  assert.equal(response.status, status, path);
  if (status === 500) {
    await response.body.cancel();
    return;
  }
  return response.json();
}

async function get(request, path, status = 200) {
  const response = await request(path);
  assert.equal(response.status, status, path);
  return response;
}

function recordHttp(t, scenario, results) {
  t.diagnostic('HTTP_RESULT ' + JSON.stringify({ scenario, ...results }));
}

async function withDemo(token, check, staff = {}) {
  const child = spawn(process.execPath, [require.resolve('../server'), '--demo'], {
    env: {
      ...process.env,
      PORT: '0',
      KHATASTOCK_EXPORT_TOKEN: token,
      KHATASTOCK_CASHIER_TOKEN: '',
      KHATASTOCK_MANAGER_TOKEN: '',
      KHATASTOCK_ACCOUNTANT_TOKEN: '',
      ...staff
    },
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 20000
  });
  const closed = once(child, 'close');
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const match = line.match(/in-memory demo.*(http:\/\/127\.0\.0\.1:\d+)/);
      if (!match) continue;
      await check(httpClient(match[1]));
      return;
    }
    assert.fail('Demo exited before startup');
  } finally {
    child.kill();
    await closed;
  }
}

test('export is disabled without configuration', async t => {
  await withDemo('', async request => {
    const response = await get(request, '/api/admin/export', 403);
    recordHttp(t, 'unconfigured export', { status: response.status });
  });
});

test('only a valid bearer token exports the isolated demo', async t => {
  const token = randomBytes(32).toString('hex');
  await withDemo(token, async request => {
    const path = '/api/admin/export';
    const missing = await request(path);
    const query = await request(path + '?key=' + token);
    const authorize = value => request(path, { headers: { Authorization: 'Bearer ' + value } });
    const wrong = await authorize('x'.repeat(token.length));
    const response = await authorize(token);
    const statuses = [missing.status, query.status, wrong.status, response.status];
    assert.deepEqual(statuses, [403, 403, 403, 200]);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.ok(isDeepStrictEqual(await response.json(), fixture), 'Export must match the synthetic fixture');
    recordHttp(t, 'configured export', { missing: statuses[0], query: statuses[1], wrong: statuses[2], valid: statuses[3] });
  });
});

const khataCart = {
  items: [{ id: 1, qty: 1 }], customerId: 1, paymentMode: 'khata', status: 'pending'
};

test('staff permissions apply to direct checkout, cancellation and export requests', async () => {
  const [cashier, manager, accountant, legacy, unknown] =
    Array.from({ length: 5 }, () => randomBytes(32).toString('hex'));

  await withDemo(legacy, async request => {
    async function call(path, status, { token, body, key, headers = {} } = {}) {
      const response = await request('/api' + path, {
        method: body ? 'POST' : 'GET',
        body: body && JSON.stringify(body),
        headers: {
          ...headers,
          ...(body && { 'Content-Type': 'application/json' }),
          ...(token && { Authorization: 'Bearer ' + token }),
          ...(key && { 'Idempotency-Key': key })
        }
      });
      assert.equal(response.status, status, path);
      if (status === 401) assert.equal(response.headers.get('www-authenticate'), 'Bearer');
      if (path.startsWith('/admin/export')) assert.equal(response.headers.get('cache-control'), 'no-store');
      return response;
    }

    const exportPath = '/admin/export';
    const snapshot = async () => (await call(exportPath, 200, { token: accountant })).json();
    const checkout = (status, token, key) => call('/orders', status, { token, key, body: khataCart });
    const cancel = (id, status, token) => call('/orders/' + id + '/cancel', status, { token, body: {} });

    await call(exportPath, 401);
    await call(exportPath + '?key=' + accountant, 401);
    await call(exportPath, 401, { token: legacy });
    await call(exportPath, 403, { token: cashier });
    await call(exportPath, 403, { token: manager });
    await call('/orders', 401, { body: khataCart, headers: { 'X-Staff-Role': 'manager' } });
    await checkout(401, unknown);
    await checkout(403, accountant, 'staff-checkout');
    assert.deepEqual(await snapshot(), fixture);

    const sale = await (await checkout(201, cashier, 'staff-checkout')).json();
    assert.equal(sale.total, 105);
    const charged = await snapshot();
    await checkout(401, undefined, 'staff-checkout');
    await checkout(403, accountant, 'staff-checkout');
    assert.deepEqual(await (await checkout(201, cashier, 'staff-checkout')).json(), sale);
    await cancel(sale.id, 401);
    await cancel(sale.id, 403, cashier);
    await cancel(sale.id, 403, accountant);
    assert.deepEqual(await snapshot(), charged);

    assert.equal((await (await cancel(sale.id, 200, manager)).json()).status, 'cancelled');
    const managerSale = await (await checkout(201, manager, 'manager-checkout')).json();
    assert.equal(managerSale.total, 105);
  }, {
    KHATASTOCK_CASHIER_TOKEN: cashier,
    KHATASTOCK_MANAGER_TOKEN: manager,
    KHATASTOCK_ACCOUNTANT_TOKEN: accountant
  });
});

test('staff configuration rejects malformed and shared credentials', () => {
  const { configuredStaffRole } = require('../lib/staff-access');
  assert.throws(() => configuredStaffRole({ KHATASTOCK_CASHIER_TOKEN: 'short' }), /64-character hex token/);
  const token = randomBytes(32).toString('hex');
  assert.throws(() => configuredStaffRole({
    KHATASTOCK_CASHIER_TOKEN: token,
    KHATASTOCK_MANAGER_TOKEN: token
  }), /distinct tokens/);
});

test('two fresh demo sessions reproduce the same sale, settlement and reversal', async t => {
  for (let session = 1; session <= 2; session++) {
    await withDemo('', async request => {
      const stock = async () => (await (await get(request, '/api/products')).json())[0].sellable;
      const balance = async () => (await (await get(request, '/api/customers')).json()).customers[0].balance;
      assert.equal(await stock(), 1);
      assert.equal(await balance(), 0);
      const sale = await post(request, '/orders', khataCart, 201, 'demo-order');
      assert.deepEqual([sale.id, sale.tax, sale.total], [1001, 5, 105]);
      assert.equal(sale.status, 'pending');
      const dispatched = await post(request, '/orders/1001/dispatch', {}, 200);
      assert.equal(dispatched.status, 'completed');
      await post(request, '/orders/1001/dispatch', {}, 409);
      await post(request, '/orders', khataCart, 409);
      assert.deepEqual(await post(request, '/orders', khataCart, 201, 'demo-order'), sale);
      await post(request, '/customers/1/settle', { amount: 'bad' }, 400, 'demo-settlement');
      assert.equal(await stock(), 0);
      assert.equal(await balance(), 105);
      const paid = await post(request, '/customers/1/settle', { amount: '50.05' }, 201, 'demo-settlement');
      assert.deepEqual(await post(request, '/customers/1/settle', { amount: '50.05' }, 201, 'demo-settlement'), paid);
      const settledBalance = await balance();
      assert.equal(settledBalance, 54.95);
      const cancelled = await post(request, '/orders/1001/cancel', {}, 200);
      assert.equal(cancelled.status, 'cancelled');
      await post(request, '/orders/1001/cancel', {}, 400);
      const finalStock = await stock();
      const finalBalance = await balance();
      assert.equal(finalStock, 1);
      assert.equal(finalBalance, -50.05);
      recordHttp(t, 'Khata sale and reversal', {
        session, orderId: sale.id, tax: sale.tax, total: sale.total, settledBalance, finalStock, finalBalance,
        checkout: 201, dispatch: 200, repeatDispatch: 409, oversell: 409, invalidSettlement: 400,
        settlement: 201, cancel: 200, repeatCancel: 400
      });
    });
  }
});

// Load the real app in demo mode so tests can change rules or fail a write
// while requests still pass through the normal HTTP handlers.
process.argv.push('--demo');
const app = require('../server');
const config = require('../config');
const store = require('../lib/store');
process.argv.pop();
app.set('env', 'test');

async function withDemoApp(t) {
  assert.equal(config.demo, true);
  store.write(structuredClone(fixture));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  return httpClient('http://127.0.0.1:' + server.address().port);
}

function billedAmounts({ subtotal, discount, tax, total }) {
  return { subtotal, discount, tax, total };
}

test('HTTP preview and checkout agree, and reprints survive GST and coupon changes', async t => {
  const request = await withDemoApp(t);
  const cart = { items: [{ id: 2, qty: 2 }], coupon: ' save10 ' };
  const expected = { subtotal: 2240, discount: 150, tax: 104.5, total: 2194.5 };
  await post(request, '/pricing/preview', { items: [{ id: 2, qty: 0 }] }, 400);
  const invalid = await post(request, '/pricing/preview', { ...cart, coupon: 'DIWALI20' }, 200);
  assert.equal(invalid.couponStatus.valid, false);
  assert.deepEqual(billedAmounts(invalid.totals), { subtotal: 2240, discount: 0, tax: 112, total: 2352 });
  const preview = await post(request, '/pricing/preview', cart, 200);
  assert.equal(preview.couponStatus.valid, true);
  assert.equal(preview.couponStatus.code, 'SAVE10');
  assert.deepEqual(billedAmounts(preview.totals), expected);
  assert.deepEqual(store.read(), fixture, 'Preview is read-only');

  const sale = await post(request, '/orders', cart, 201);
  assert.deepEqual(billedAmounts(sale), billedAmounts(preview.totals));
  const invoicePath = `/orders/${sale.id}/invoice`;
  const original = await get(request, invoicePath);
  assert.match(original.headers.get('content-type'), /^text\/html\b/);
  const html = await original.text();
  assert.match(html, /<td class="r">5%<\/td><td class="r">₹104\.50<\/td>/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹2194\.50<\/td>/);
  assert.match(html, /-₹150\.00/);

  const oldRate = config.tax.hsnSlabs['1508'];
  const oldActive = config.coupons.SAVE10.active;
  t.after(() => {
    config.tax.hsnSlabs['1508'] = oldRate;
    config.coupons.SAVE10.active = oldActive;
  });
  config.tax.hsnSlabs['1508'] = 18;
  config.coupons.SAVE10.active = false;
  const changed = await post(request, '/pricing/preview', cart, 200);
  assert.equal(changed.couponStatus.valid, false);
  assert.deepEqual(billedAmounts(changed.totals), { subtotal: 2240, discount: 0, tax: 403.2, total: 2643.2 });
  await post(request, '/orders', cart, 400);

  const reprint = await get(request, invoicePath);
  assert.ok(await reprint.text() === html, 'Reprinted HTML must match the issued invoice');
  const missing = await get(request, '/orders/9999/invoice', 404);
  await missing.text();

  const db = store.read();
  const legacy = { ...db.orders[0], id: 9998 };
  delete legacy.pricingSnapshot;
  db.orders.push(legacy);
  store.write(db);
  const legacyResponse = await get(request, '/orders/9998/invoice');
  const legacyHtml = await legacyResponse.text();
  assert.match(legacyHtml, /<td class="r">&mdash;<\/td><td class="r">&mdash;<\/td>/);
  assert.match(legacyHtml, /Original line GST was not recorded/);
  assert.match(legacyHtml, /Invoice Total<\/td><td class="r">₹2194\.50<\/td>/);
  recordHttp(t, 'preview and invoice reprint', {
    checkout: billedAmounts(sale), changedPreview: billedAmounts(changed.totals),
    original: original.status, reprint: reprint.status, identical: true,
    missing: missing.status, legacy: legacyResponse.status, legacyLineGstOmitted: true
  });
});

test('HTTP write failures leave demo state intact and retries apply each operation once', async t => {
  const request = await withDemoApp(t);
  const operations = [
    { path: '/orders', body: khataCart, status: 201 },
    { path: '/orders/1001/dispatch', body: {}, status: 200 },
    { path: '/customers/1/settle', body: { amount: '50.05' }, status: 201 },
    { path: '/orders/1001/cancel', body: {}, status: 200 }
  ];
  for (const { path, body, status } of operations) {
    const before = store.read();
    const write = t.mock.method(store, 'write', () => { throw new Error('Simulated demo write failure'); });
    try {
      await post(request, path, body, 500);
      assert.equal(write.mock.callCount(), 1, path);
      assert.deepEqual(store.read(), before, path);
    } finally {
      write.mock.restore();
    }
    await post(request, path, body, status);
    recordHttp(t, 'failed write and retry', { path, failure: 500, retry: status, stateUnchanged: true });
  }

  const db = store.read();
  assert.deepEqual(db.products, fixture.products);
  assert.equal(db.customers[0].balance, -50.05);
  assert.deepEqual(db.orders.map(({ id, status }) => ({ id, status })), [{ id: 1001, status: 'cancelled' }]);
  assert.deepEqual(db.settlements.map(({ id, amount }) => ({ id, amount })), [{ id: 501, amount: 50.05 }]);
  assert.deepEqual([db.nextOrderId, db.nextSettlementId], [1002, 502]);
  assert.deepEqual(db.auditLog.map(entry => entry.action), [
    'ORDER_CANCELLED', 'KHATA_SETTLEMENT', 'ORDER_DISPATCHED', 'ORDER_CREATED'
  ]);
});
