const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { createApp } = require('../server');
const dates = require('../lib/dates');
const { configuredAccounts } = require('../lib/staff-sessions');
const fixture = require('../fixtures/demo.json');

test('assistant answers cite only records in the authorized store and never write', async t => {
  t.mock.method(dates, 'today', () => '31/03/2025');
  const north = structuredClone(fixture);
  const south = structuredClone(fixture);
  north.orders.push({ id: 1001, date: '28/02/2025', total: 105, customerId: 1, paymentMode: 'khata', status: 'pending' });
  south.orders.push({ id: 1001, date: '31/03/2025', total: 210, customerId: 1, paymentMode: 'khata', status: 'completed' });
  south.orders.push({ id: 1002, date: '31/03/2025', total: 50, status: 'completed', returnId: 1 });
  south.orders.push({ id: 1003, date: '31/03/2025', subtotal: 70, tax: 10 });
  north.customers[0].totalBilled = 105;
  north.customers[0].totalSettled = 50.05;
  south.customers[0].totalBilled = 210;
  south.products[0].stock = 9;
  const stores = { north, south };
  const before = structuredClone(stores);
  const reads = [];
  const repository = {
    forStore(id) {
      return { read() { reads.push(id); return stores[id]; } };
    }
  };
  const staff = [
    { id: 'north-cashier', role: 'cashier', storeIds: ['north'] },
    { id: 'both-manager', role: 'manager', storeIds: ['north', 'south'] }
  ].map(account => ({ ...account, key: randomBytes(32).toString('hex') }));
  const accounts = configuredAccounts(JSON.stringify(staff.map(({ key, ...account }) => ({
    ...account, keyHash: createHash('sha256').update(key).digest('hex')
  }))));
  const server = createApp(repository, null, accounts).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const stock = '/api/assistant?question=sellable-stock&productId=1';
  const bill = '/api/assistant?question=bill-status&orderId=1001';
  const ageing = '/api/assistant?question=khata-ageing&customerId=1';

  async function request(path, status, { cookie, store, body } = {}) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(cookie && { Cookie: cookie }),
        ...(store && { 'X-KhataStock-Store': store }),
        ...(body && { 'Content-Type': 'application/json', 'X-KhataStock-Request': '1' })
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    });
    assert.equal(response.status, status, path);
    return response;
  }

  async function signIn({ id, key }) {
    const response = await request('/api/staff/session', 200, { body: { id, key } });
    return response.headers.get('set-cookie').split(';')[0];
  }

  await request(stock, 401);
  const cashier = await signIn(staff[0]);
  const manager = await signIn(staff[1]);
  for (const path of [stock, bill, ageing]) await request(path, 403, { cookie: cashier, store: 'south' });
  for (const path of [
    stock + '&storeId=south', stock + '&productId=2', stock + '&question=khata-ageing',
    '/api/assistant?question=cancel-order&orderId=1001',
    '/api/assistant?question=constructor&productId=1',
    '/api/assistant?question=sellable-stock&productId[]=1',
    '/api/assistant?question=sellable-stock&productId=9007199254740992'
  ]) await request(path, 400, { cookie: cashier });
  await request(bill, 404, { cookie: cashier, body: { cancel: true } });
  assert.deepEqual(reads, []);

  const missing = '/api/assistant?question=bill-status&orderId=1002';
  const missingInNorth = await request(missing, 404, { cookie: cashier });
  assert.deepEqual(await missingInNorth.json(), { error: 'Record not found in the selected store' });
  assert.deepEqual(reads, ['north']);
  const returned = await (await request(missing, 200, { cookie: manager, store: 'south' })).json();
  assert.equal(returned.facts.status, 'returned');
  assert.deepEqual(returned.citations, [{ type: 'order', recordId: 1002, path: '/api/orders/1002', storeId: 'south' }]);
  const legacy = await (await request('/api/assistant?question=bill-status&orderId=1003', 200,
    { cookie: manager, store: 'south' })).json();
  assert.equal(legacy.facts.totalPaise, null);
  assert.match(legacy.answer, /saved total is unavailable/);
  assert.deepEqual(legacy.citations, [{ type: 'order', recordId: 1003, path: '/api/orders/1003', storeId: 'south' }]);

  for (const [store, sellableUnits, totalPaise, status, balancePaise] of [
    ['north', 1, 10500, 'pending', 5495], ['south', 7, 21000, 'completed', 21000]
  ]) {
    const session = store === 'north' ? { cookie: cashier } : { cookie: manager, store };
    const answers = await Promise.all([stock, bill, ageing].map(async path => {
      const response = await request(path, 200, session);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const result = await response.json();
      assert.equal(result.storeId, store);
      assert.ok(result.answer.length);
      assert.ok(result.citations.every(source => source.storeId === store));
      return result;
    }));
    const [stockAnswer, billAnswer, ageingAnswer] = answers;
    assert.equal(stockAnswer.facts.sellableUnits, sellableUnits);
    assert.equal(billAnswer.facts.totalPaise, totalPaise);
    assert.equal(billAnswer.facts.status, status);
    assert.equal(ageingAnswer.facts.balancePaise, balancePaise);

    const [productRef] = stockAnswer.citations;
    const [orderRef] = billAnswer.citations;
    const [customerRef, ageingRef] = ageingAnswer.citations;
    assert.deepEqual([productRef.type, orderRef.type, customerRef.type, ageingRef.type],
      ['product', 'order', 'customer', 'khata-ageing-row']);
    const [products, record, ledger, report] = await Promise.all([
      productRef, orderRef, customerRef, ageingRef
    ].map(async source => (await request(source.path, 200, { ...session, store: source.storeId })).json()));
    assert.equal(products.find(row => row.id === productRef.recordId).sellable, sellableUnits);
    assert.equal(record.id, orderRef.recordId);
    assert.equal(Math.round(record.total * 100), totalPaise);
    assert.equal(Math.round(ledger.customers.find(row => row.id === customerRef.recordId).balance * 100), balancePaise);
    assert.deepEqual(report.accounts.find(row => row.customerId === ageingRef.recordId).bucketsPaise, ageingAnswer.facts.bucketsPaise);
  }
  assert.deepEqual(stores, before);
});
