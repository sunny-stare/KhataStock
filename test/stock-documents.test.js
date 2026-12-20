const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');

process.argv.push('--demo');
const { createApp } = require('../server');
const dates = require('../lib/dates');
const history = require('../lib/history');
const store = require('../lib/store');

test('receives a supplier invoice and records one return per order with explicit stock disposition', async t => {
  const cashier = 'cashier fixture';
  const manager = 'manager fixture';
  const accountant = 'accountant fixture';
  const server = createApp(undefined, value => ({
    [cashier]: 'cashier', [manager]: 'manager', [accountant]: 'accountant'
  })[value], null).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function request(path, body, key, role = manager) {
    const response = await fetch(origin + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: role, ...(key && { 'Idempotency-Key': key }) },
      body: body && JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  }

  const goods = {
    supplierCode: 'demo-1', supplierName: 'Synthetic Supplier', invoiceNumber: 'SI-001',
    invoiceDate: dates.today(),
    lines: [{ productId: 1, quantity: 2, unitCostPaise: 8000, taxPaise: 800 }]
  };
  assert.equal((await request('/supplier-receipts', goods, 'supplier-1', cashier)).status, 403);
  const receipts = await Promise.all([
    request('/supplier-receipts', goods, 'supplier-1'),
    request('/supplier-receipts', goods, 'supplier-1')
  ]);
  assert.deepEqual(receipts[0], receipts[1]);
  assert.equal(receipts[0].status, 201);
  assert.equal(receipts[0].body.totalPaise, 16800);
  assert.equal((await request('/supplier-receipts', goods, 'supplier-2')).status, 409);
  assert.equal((await request('/supplier-receipts', null, null, accountant)).body.length, 1);
  assert.deepEqual(store.read().products.map(row => [row.id, row.stock, row.reserved])[0], [1, 5, 2]);

  const first = await request('/orders', {
    items: [{ id: 1, qty: 1 }], customerId: 1, paymentMode: 'khata'
  }, 'sold-1');
  assert.equal(first.status, 201);
  const restock = { restock: true, reason: 'Pack intact' };
  const firstPath = '/orders/' + first.body.id;
  assert.equal((await request(firstPath + '/return', restock, 'return-1', cashier)).status, 403);
  const invoice = await (await fetch(origin + '/orders/' + first.body.id + '/invoice')).text();
  const returned = await request(firstPath + '/return', restock, 'return-1');
  assert.equal(returned.status, 201);
  assert.equal(returned.body.amountPaise, 10500);
  assert.equal(returned.body.disposition, 'khata_credit');
  assert.deepEqual(returned.body.taxReviewDraft.lines.map(line => line.taxPaise), [500]);
  assert.equal(returned.body.taxReviewDraft.status, 'draft');
  assert.deepEqual(await request(firstPath + '/return', restock, 'return-1'), returned);
  assert.equal((await request(firstPath + '/return', restock, 'return-other')).status, 409);
  assert.equal((await request(firstPath + '/cancel', {})).status, 400);
  assert.equal(await (await fetch(origin + '/orders/' + first.body.id + '/invoice')).text(), invoice);

  const second = await request('/orders', { items: [{ id: 1, qty: 1 }], paymentMode: 'cash' }, 'sold-2');
  const disposed = await request('/orders/' + second.body.id + '/return', { restock: false, reason: 'Damaged' }, 'return-2');
  assert.equal(disposed.status, 201);
  assert.equal(disposed.body.disposition, 'cash_refund_recorded');
  const final = store.read();
  assert.deepEqual([final.products[0].stock, final.products[0].reserved, final.customers[0].balance], [4, 2, 0]);
  assert.deepEqual(history.verify(final).stock[0], { id: 1, onHand: 4, held: 2, sellable: 2 });
  assert.equal((await request('/sale-returns', null, null, accountant)).body.length, 2);
  assert.equal((await request('/orders?status=returned')).body.length, 2);
  assert.equal((await request('/orders?status=completed')).body.length, 0);
});
