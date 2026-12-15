const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createApp } = require('../server');
const config = require('../config');
const inventory = require('../lib/inventory');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const createPool = require('../lib/postgres/pool');
const createRepository = require('../lib/postgres/repository');
const migrate = require('../lib/postgres/migrate');
const { reconcile } = require('../lib/postgres/snapshot');
const fixture = require('../fixtures/demo.json');

const adminUrl = process.env.KHATASTOCK_TEST_DATABASE_URL;

function historicalSnapshot() {
  const db = structuredClone(fixture);
  const { items } = inventory.resolveItems(db.products, [{ id: 2, qty: 2 }]);
  const totals = pricing.computeTotals(items, 'SAVE10');
  const issued = orders.add(db, { date: '2025-01-03', items, totals, coupon: 'SAVE10' });
  const legacy = orders.add(db, { date: '2024-12-31', items, totals, coupon: 'SAVE10' });
  delete legacy.pricingSnapshot;
  // The legacy bill used an earlier rule and its line GST cannot be reconstructed.
  db.orders.push({ ...legacy, id: db.nextOrderId++, tax: 105, total: 2195 });
  db.products[1].stock -= 6;
  Object.assign(db.customers[1], { openingBalance: 125.25, totalSettled: 50.05, balance: 75.2 });
  db.settlements.push({ id: db.nextSettlementId++, customerId: 2, amount: 50.05 });
  db.auditLog.push({ ts: '2025-01-03T00:00:00.000Z', action: 'ORDER_CREATED', details: 'Synthetic history' });
  return { db, issued };
}

async function listen(repository, t) {
  const app = createApp(repository);
  app.set('env', 'test');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const base = 'http://127.0.0.1:' + server.address().port;
  return (path, body) => fetch(base + path, {
    signal: AbortSignal.timeout(8000),
    ...(body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    })
  });
}

async function waitForBlockedTills(pool) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { rows: [row] } = await pool.query(`
      SELECT count(*)::int AS blocked FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FOR UPDATE%'
    `);
    if (row.blocked === 2) return;
    await delay(40);
  }
  assert.fail('Both independent tills must reach the PostgreSQL lock');
}

test('PostgreSQL v0.1 import, simultaneous checkout and rollback', {
  skip: !adminUrl && 'Set KHATASTOCK_TEST_DATABASE_URL to a server that permits disposable databases',
  timeout: 30000
}, async t => {
  const admin = createPool(adminUrl);
  const name = 'khatastock_test_' + randomBytes(8).toString('hex');
  const url = new URL(adminUrl);
  url.pathname = '/' + name;
  const tillA = createPool(url.href);
  const tillB = createPool(url.href);
  let created = false;
  t.after(async () => {
    try {
      await Promise.all([tillA.end(), tillB.end()]);
      if (created) await admin.query('DROP DATABASE ' + name);
    } finally {
      await admin.end();
    }
  });
  await admin.query('CREATE DATABASE ' + name);
  created = true;

  const repository = createRepository(tillA);
  const { db, issued } = historicalSnapshot();
  await t.test('applies migrations once and reconciles a synthetic historical import', async t => {
    assert.deepEqual(await migrate(tillA), ['001_initial.sql']);
    assert.deepEqual(await migrate(tillB), []);
    const invalid = structuredClone(db);
    invalid.settlements[0].amount = 50.051;
    await assert.rejects(repository.importSnapshot(invalid), /Expected exact paise for amount/);
    assert.equal((await tillA.query('SELECT count(*)::int AS count FROM khatastock.products')).rows[0].count, 0);
    await assert.rejects(repository.read(), /Import a JSON snapshot/);

    const report = await repository.importSnapshot(db);
    assert.deepEqual(report, reconcile(db));
    assert.deepEqual(await repository.read(), db);
    await assert.rejects(repository.importSnapshot(fixture), /already initialized/);
    assert.deepEqual(report.counts, { products: 4, customers: 2, orders: 3, settlements: 1, auditLog: 1 });
    assert.deepEqual(report.stock[0], { id: 1, onHand: 3, held: 2, sellable: 1 });
    assert.deepEqual(report.balances.map(row => row.balance), [0, 75.2]);
    assert.deepEqual(report.invoices.map(row => [row.total, row.provenance]),
      [[2194.5, 'snapshot'], [2194.5, 'reconstructed'], [2195, 'unavailable']]);
    assert.deepEqual((await tillA.query('SELECT total_paise FROM khatastock.orders ORDER BY id')).rows,
      [{ total_paise: '219450' }, { total_paise: '219450' }, { total_paise: '219500' }]);
    assert.equal((await tillA.query('SELECT balance_paise FROM khatastock.customers WHERE id = 2')).rows[0].balance_paise, '7520');
    t.diagnostic('HTTP_RESULT ' + JSON.stringify({ scenario: 'PostgreSQL synthetic import', ...report }));
  });

  await t.test('races separate app instances for the last sellable unit and preserves the invoice', async t => {
    const requestA = await listen(repository, t);
    const requestB = await listen(createRepository(tillB), t);
    const body = { items: [{ id: 1, qty: 1 }], customerId: 1, paymentMode: 'khata', status: 'pending' };
    const before = await repository.read();
    const gate = await tillA.connect();
    let requests = [];
    try {
      await gate.query('BEGIN');
      await gate.query('SELECT singleton FROM khatastock.store WHERE singleton FOR UPDATE');
      requests = [requestA('/api/orders', body), requestB('/api/orders', body)];
      // Register handlers immediately so a timeout while blocked remains observable.
      requests.forEach(request => request.catch(() => {}));
      await waitForBlockedTills(tillA);
    } finally {
      try {
        await gate.query('ROLLBACK');
      } finally {
        gate.release();
      }
    }
    const responses = await Promise.all(requests);
    const statuses = responses.map(response => response.status).sort();
    assert.deepEqual(statuses, [201, 409]);
    const sale = await responses.find(response => response.status === 201).json();
    const rejected = await responses.find(response => response.status === 409).json();
    assert.match(rejected.error, /0 sellable available/);
    assert.equal(sale.id, before.nextOrderId);
    assert.equal(sale.total, 105);
    const saved = await repository.read();
    assert.equal(saved.orders.length, before.orders.length + 1);
    assert.equal(saved.auditLog.length, before.auditLog.length + 1);
    assert.equal(saved.nextOrderId, before.nextOrderId + 1);
    assert.equal(saved.products[0].stock, 2);
    assert.equal(saved.products[0].reserved, 2);
    assert.equal(saved.customers[0].totalBilled, 105);
    assert.equal(saved.customers[0].balance, 105);

    const invoicePath = '/orders/' + sale.id + '/invoice';
    const original = await (await requestB(invoicePath)).text();
    const historical = await (await requestB('/orders/' + issued.id + '/invoice')).text();
    const rate = config.tax.hsnSlabs['1006'];
    const oilRate = config.tax.hsnSlabs['1508'];
    try {
      config.tax.hsnSlabs['1006'] = 18;
      config.tax.hsnSlabs['1508'] = 18;
      assert.equal(await (await requestA(invoicePath)).text(), original);
      assert.equal(await (await requestA('/orders/' + issued.id + '/invoice')).text(), historical);
    } finally {
      config.tax.hsnSlabs['1006'] = rate;
      config.tax.hsnSlabs['1508'] = oilRate;
    }
    const dispatched = await requestA('/api/orders/' + sale.id + '/dispatch', {});
    assert.equal(dispatched.status, 200);
    const settlement = await requestB('/api/customers/1/settle', { amount: '50.05' });
    assert.equal(settlement.status, 201);
    assert.equal((await settlement.json()).customer.balance, 54.95);
    const cancelled = await requestA('/api/orders/' + sale.id + '/cancel', {});
    assert.equal(cancelled.status, 200);
    const after = await repository.read();
    assert.equal(after.products[0].stock, 3);
    assert.equal(after.products[0].reserved, 2);
    assert.equal(after.customers[0].balance, -50.05);
    t.diagnostic('HTTP_RESULT ' + JSON.stringify({
      scenario: 'PostgreSQL last-unit race', statuses, sellable: 0, charged: 105,
      settlement: 50.05, invoiceIdentical: true, afterCancellation: after.customers[0].balance
    }));
  });

  await t.test('rolls back stock, Khata, invoice, audit and counters on a late database failure', async t => {
    const request = await listen(repository, t);
    const before = await repository.read();
    const body = { items: [{ id: 1, qty: 1 }], customerId: 1, paymentMode: 'khata' };
    await tillA.query(`
      CREATE FUNCTION khatastock.fail_checkout() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT FROM khatastock.orders WHERE id = OLD.next_order_id)
           AND (SELECT stock FROM khatastock.products WHERE id = 1) = 2
           AND (SELECT balance_paise FROM khatastock.customers WHERE id = 1) = 5495
           AND (SELECT record->>'action' FROM khatastock.audit_log WHERE id = 0) = 'ORDER_CREATED' THEN
          RAISE EXCEPTION 'injected late checkout failure' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER fail_checkout BEFORE UPDATE ON khatastock.store
      FOR EACH ROW EXECUTE FUNCTION khatastock.fail_checkout();
    `);
    try {
      const failed = await request('/api/orders', body);
      await failed.text();
      assert.equal(failed.status, 500);
      assert.deepEqual(await createRepository(tillB).read(), before);
      assert.equal((await request('/orders/' + before.nextOrderId + '/invoice')).status, 404);
    } finally {
      await tillA.query('DROP TRIGGER fail_checkout ON khatastock.store');
      await tillA.query('DROP FUNCTION khatastock.fail_checkout()');
    }
    const retry = await request('/api/orders', body);
    assert.equal(retry.status, 201);
    assert.equal((await retry.json()).id, before.nextOrderId);
    t.diagnostic('HTTP_RESULT ' + JSON.stringify({
      scenario: 'PostgreSQL late write failure', failure: 500, unchanged: true, retry: 201, reusedUncommittedId: true
    }));
  });
});
