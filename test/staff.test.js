const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { createApp } = require('../server');
const { configuredAccounts } = require('../lib/staff-sessions');
const fixture = require('../fixtures/demo.json');

test('staff account configuration rejects ambiguous or malformed identities', () => {
  const keyHash = randomBytes(32).toString('hex');
  const valid = { id: 'manager', role: 'manager', keyHash };
  assert.equal(configuredAccounts(''), null);
  for (const entries of [[], [valid, valid], [valid, { ...valid, id: 'second' }],
    [{ ...valid, id: 'Unknown ID' }], [{ ...valid, role: 'owner' }], [{ ...valid, keyHash: 'short' }]]) {
    assert.throws(() => configuredAccounts(JSON.stringify(entries)), /staff account|Staff accounts/);
  }
});

test('individual staff sessions protect data routes and attribute committed actions', async t => {
  const ids = ['cashier', 'manager', 'accountant', 'other-cashier'];
  const keys = Object.fromEntries(ids.map(id => [id, randomBytes(32).toString('hex')]));
  const accounts = configuredAccounts(JSON.stringify(ids.map(id => ({
    id, role: id === 'other-cashier' ? 'cashier' : id,
    keyHash: createHash('sha256').update(keys[id]).digest('hex')
  }))));
  let db = structuredClone(fixture);
  const repository = {
    read: () => structuredClone(db),
    transact(change) {
      const state = structuredClone(db);
      const result = change(state);
      if (result.commit) db = state;
      return result.value;
    }
  };
  const server = createApp(repository, null, accounts).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const session = '/api/staff/session';

  async function request(path, status, { cookie, body, key, requestHeader = true, register = {} } = {}) {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(cookie && { Cookie: cookie }),
        ...(key && { 'Idempotency-Key': key }),
        ...(requestHeader && { 'X-KhataStock-Request': '1' }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...register
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    });
    assert.equal(response.status, status, path);
    return response;
  }
  const cart = { items: [{ id: 1, qty: 1 }], customerId: 1, paymentMode: 'khata', status: 'pending' };
  const writes = ['/api/orders', '/api/orders/1001/dispatch', '/api/orders/1001/cancel', '/api/customers/1/settle'];
  const ageingPath = '/api/reports/khata-ageing';
  const reads = ['/api/products', '/api/coupons', '/api/orders', '/api/customers', '/api/reports/dashboard',
    '/api/reports/gst-reconciliation', ageingPath, '/api/admin/export', '/api/orders/1001', '/orders/1001/invoice'];

  for (const path of reads) await request(path, 401);
  for (const path of [...writes, '/api/pricing/preview']) await request(path, 401, { body: cart });
  await request(session, 403, { body: { id: 'manager', key: keys.manager }, requestHeader: false });
  await request(session, 401, { body: { id: 'manager', key: keys.cashier } });

  async function signIn(id) {
    const result = await request(session, 200, { body: { id, key: keys[id] } });
    const header = result.headers.get('set-cookie');
    assert.match(header, /HttpOnly/);
    assert.match(header, /SameSite=Strict/);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    const cookie = header.split(';')[0];
    assert.equal((await (await request(session, 200, { cookie })).json()).staff.id, id);
    return cookie;
  }
  const cashier = await signIn('cashier');
  const manager = await signIn('manager');
  const accountant = await signIn('accountant');
  const otherCashier = await signIn('other-cashier');
  for (const cookie of [cashier, manager, accountant]) {
    const response = await request(ageingPath, 200, { cookie });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).totals.receivablePaise, 0);
  }
  for (const path of writes) await request(path, 403, { cookie: accountant, body: cart });
  await request('/api/admin/export', 403, { cookie: cashier });
  await request('/api/admin/export', 403, { cookie: manager });
  await request('/api/orders', 403, { cookie: cashier, body: cart, requestHeader: false });
  const staleRegister = { 'Sec-Fetch-Site': 'same-origin', 'X-KhataStock-Staff': 'cashier', 'X-KhataStock-Store': 'default' };
  for (const path of [...writes, '/api/orders/1001/return', '/api/supplier-receipts', '/api/stock-transfers']) {
    await request(path, 403, { cookie: manager, body: {}, register: staleRegister });
    await request(path, 403, { cookie: manager, body: {}, register: { 'Sec-Fetch-Site': 'same-origin' } });
  }
  await request('/api/customers', 403, { cookie: manager, register: staleRegister });
  assert.deepEqual(db, fixture);

  const sale = await (await request('/api/orders', 201, { cookie: cashier, body: cart, key: 'sale' })).json();
  const orderPath = '/api/orders/' + sale.id;
  await request('/api/orders', 409, { cookie: otherCashier, body: cart, key: 'sale' });
  assert.deepEqual(await (await request('/api/orders', 201, { cookie: cashier, body: cart, key: 'sale' })).json(), sale);
  await request(orderPath + '/dispatch', 200, { cookie: cashier, body: {} });
  await request('/api/customers/1/settle', 201, { cookie: cashier, body: { amount: '50.05', note: '<script>QA</script>' } });
  await request(orderPath + '/cancel', 403, { cookie: cashier, body: {} });
  await request(orderPath + '/cancel', 200, { cookie: manager, body: {} });
  const invoice = await request('/orders/' + sale.id + '/invoice', 200, { cookie: accountant });
  const boundInvoice = '/orders/' + sale.id + '/invoice?registerStaff=accountant&registerStore=default';
  await request(boundInvoice, 200, { cookie: accountant });
  await request(boundInvoice, 403, { cookie: manager });
  await request('/orders/' + sale.id + '/invoice?registerStaff=accountant', 403, { cookie: accountant });
  assert.match(invoice.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(invoice.headers.get('cache-control'), 'no-store');
  const snapshot = await (await request('/api/admin/export', 200, { cookie: accountant })).json();
  assert.deepEqual(snapshot.auditLog.slice(0, 4).map(({ action, staffId, role }) => [action, staffId, role]), [
    ['ORDER_CANCELLED', 'manager', 'manager'],
    ['KHATA_SETTLEMENT', 'cashier', 'cashier'],
    ['ORDER_DISPATCHED', 'cashier', 'cashier'],
    ['ORDER_CREATED', 'cashier', 'cashier']
  ]);
  await request('/api/staff/sign-out', 204, { cookie: manager, body: {} });
  await request(orderPath + '/cancel', 401, { cookie: manager, body: {} });
});
