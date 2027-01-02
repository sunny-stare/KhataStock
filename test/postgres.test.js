const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { createApp } = require('../server');
const config = require('../config');
const inventory = require('../lib/inventory');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const createPool = require('../lib/postgres/pool');
const createRepository = require('../lib/postgres/repository');
const migrate = require('../lib/postgres/migrate');
const { convert, reconcile } = require('../lib/postgres/snapshot');
const history = require('../lib/history');
const { files: openingFiles } = require('../lib/opening-preview');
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

async function listen(repository, t, accounts = null) {
  const app = createApp(repository, null, accounts);
  app.set('env', 'test');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const base = 'http://127.0.0.1:' + server.address().port;
  return (path, body, key, cookie, storeId) => fetch(base + path, {
    signal: AbortSignal.timeout(8000),
    headers: {
      ...(body && { 'Content-Type': 'application/json', 'X-KhataStock-Request': '1' }),
      ...(key && { 'Idempotency-Key': key }),
      ...(cookie && { Cookie: cookie }),
      ...(storeId && { 'X-KhataStock-Store': storeId })
    },
    ...(body && {
      method: 'POST',
      body: JSON.stringify(body)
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

test('PostgreSQL import, simultaneous tills, retry, rollback and recovery', {
  skip: !adminUrl && 'Set KHATASTOCK_TEST_DATABASE_URL to a server that permits disposable databases',
  timeout: 45000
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

  await t.test('upgrades a populated v0.1 database with opening figures', async t => {
    const upgradeName = name + '_upgrade';
    const upgradeUrl = new URL(url);
    upgradeUrl.pathname = '/' + upgradeName;
    const upgradePool = createPool(upgradeUrl.href);
    t.after(async () => {
      await upgradePool.end();
      await admin.query('DROP DATABASE IF EXISTS ' + upgradeName);
    });
    await admin.query('CREATE DATABASE ' + upgradeName);
    const initialPath = path.join(__dirname, '../database/migrations/001_initial.sql');
    const sql = (await readFile(initialPath, 'utf8')).replace(/\r\n/g, '\n');
    await upgradePool.query(`
      CREATE SCHEMA khatastock;
      CREATE TABLE khatastock.schema_migrations (name text PRIMARY KEY, sha256 text NOT NULL);
      ${sql}
      UPDATE khatastock.store SET initialized = true;
    `);
    await upgradePool.query('INSERT INTO khatastock.schema_migrations VALUES ($1, $2)',
      ['001_initial.sql', createHash('sha256').update(sql).digest('hex')]);
    const snapshot = {
      products: [fixture.products[0]],
      customers: [{ ...fixture.customers[0], openingBalance: 12.34, totalBilled: 56.78, totalSettled: 9.01 }]
    };
    for (const [table, [row]] of Object.entries(snapshot)) {
      await upgradePool.query(`INSERT INTO khatastock.${table} (id, ordinal, record) VALUES ($1, 0, $2)`,
        [row.id, convert(table, row, true)]);
    }
    history.seed(snapshot);
    assert.deepEqual(await migrate(upgradePool), ['002_history.sql', '003_stock_documents.sql', '004_store_isolation.sql']);
    const upgraded = await createRepository(upgradePool).read();
    assert.deepEqual(history.verify(upgraded), history.verify(snapshot));
    assert.deepEqual(upgraded.journal, snapshot.journal);
    assert.deepEqual(upgraded.movements, snapshot.movements);
  });

  const repository = createRepository(tillA);
  const { db, issued } = historicalSnapshot();
  await t.test('applies migrations once and reconciles a synthetic historical import', async t => {
    assert.deepEqual(await migrate(tillA), ['001_initial.sql', '002_history.sql', '003_stock_documents.sql', '004_store_isolation.sql']);
    assert.deepEqual(await migrate(tillB), []);
    const invalid = structuredClone(db);
    invalid.settlements[0].amount = 50.051;
    await assert.rejects(repository.importSnapshot(invalid), /Expected exact paise for amount/);
    assert.equal((await tillA.query('SELECT count(*)::int AS count FROM khatastock.products')).rows[0].count, 0);
    await assert.rejects(repository.read(), /Import a JSON snapshot/);

    const report = await repository.importSnapshot(db);
    assert.deepEqual(report, reconcile(db));
    history.seed(db);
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
      await gate.query("SELECT store_id FROM khatastock.store WHERE store_id = 'default' FOR UPDATE");
      requests = [requestA('/api/orders', body, 'till-a'), requestB('/api/orders', body, 'till-b')];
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
    const key = responses[0].status === 201 ? 'till-a' : 'till-b';
    const replay = await requestB('/api/orders', {
      status: 'pending', paymentMode: 'khata', customerId: 1, items: [{ qty: 1, id: 1 }]
    }, key);
    assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), sale);
    assert.equal((await requestB('/api/orders', { ...body, status: 'completed' }, key)).status, 409);
    assert.equal((await requestB('/api/orders', body, 'invalid key')).status, 400);
    assert.deepEqual(await repository.read(), saved);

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
    const settlements = await Promise.all([requestA, requestB].map(request =>
      request('/api/customers/1/settle', { amount: '50.05' }, 'receipt-1')));
    assert.deepEqual(settlements.map(response => response.status), [201, 201]);
    const [settlement, settlementReplay] = await Promise.all(settlements.map(response => response.json()));
    assert.equal(settlement.customer.balance, 54.95);
    assert.deepEqual(settlementReplay, settlement);
    assert.equal((await requestA('/api/customers/2/settle', { amount: '50.05' }, 'receipt-1')).status, 409);
    const settled = await repository.read();
    assert.equal(settled.settlements.length, before.settlements.length + 1);
    assert.deepEqual(history.verify(settled).accounts[0], { id: 1, balancePaise: 5495 });
    const cancelled = await requestA('/api/orders/' + sale.id + '/cancel', {});
    assert.equal(cancelled.status, 200);
    const after = await repository.read();
    assert.equal(after.products[0].stock, 3);
    assert.equal(after.products[0].reserved, 2);
    assert.equal(after.customers[0].balance, -50.05);
    assert.deepEqual(after.journal.slice(-3).map(({ kind, billed, settled }) => [kind, billed, settled]),
      [['checkout', 10500, 0], ['settlement', 0, 5005], ['cancel', -10500, 0]]);
    assert.deepEqual(after.movements.slice(-2).map(({ kind, onHand, held }) => [kind, onHand, held]),
      [['checkout', -1, 0], ['cancel', 1, 0]]);
    assert.equal(history.verify(after).accounts[0].balancePaise, -5005);
    const afterCancelReplay = await requestA('/api/orders', body, key);
    assert.equal(afterCancelReplay.status, 201);
    assert.deepEqual(await afterCancelReplay.json(), sale);
    t.diagnostic('HTTP_RESULT ' + JSON.stringify({
      scenario: 'PostgreSQL last-unit race', statuses, sellable: 0, charged: 105,
      settlement: 50.05, invoiceIdentical: true, afterCancellation: after.customers[0].balance,
      checkoutReplay: 201, concurrentSettlementReplay: [201, 201], changedRequestConflict: 409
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
           AND (SELECT record->>'action' FROM khatastock.audit_log WHERE id = 0) = 'ORDER_CREATED'
           AND EXISTS (SELECT FROM khatastock.operation_keys WHERE key = 'rollback-sale')
           AND EXISTS (SELECT FROM khatastock.journal
                       WHERE (record->>'referenceId')::bigint = OLD.next_order_id)
           AND EXISTS (SELECT FROM khatastock.stock_movements
                       WHERE (record->>'referenceId')::bigint = OLD.next_order_id) THEN
          RAISE EXCEPTION 'injected late checkout failure' USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER fail_checkout BEFORE UPDATE ON khatastock.store
      FOR EACH ROW EXECUTE FUNCTION khatastock.fail_checkout();
    `);
    try {
      const failed = await request('/api/orders', body, 'rollback-sale');
      await failed.text();
      assert.equal(failed.status, 500);
      assert.deepEqual(await createRepository(tillB).read(), before);
      assert.equal((await request('/orders/' + before.nextOrderId + '/invoice')).status, 404);
    } finally {
      await tillA.query('DROP TRIGGER fail_checkout ON khatastock.store');
      await tillA.query('DROP FUNCTION khatastock.fail_checkout()');
    }
    const retry = await request('/api/orders', body, 'rollback-sale');
    assert.equal(retry.status, 201);
    assert.equal((await retry.json()).id, before.nextOrderId);
    t.diagnostic('HTTP_RESULT ' + JSON.stringify({
      scenario: 'PostgreSQL late write failure', failure: 500, unchanged: true, retry: 201, reusedUncommittedId: true
    }));
  });

  await t.test('persists supplier receipt and non-restocking return across repositories', async t => {
    const requestA = await listen(repository, t);
    const repoB = createRepository(tillB);
    const requestB = await listen(repoB, t);
    const stock = (await repository.read()).products[1].stock;
    const receiptBody = {
      supplierCode: 'demo', supplierName: 'Synthetic supplier', invoiceNumber: 'SI-01', invoiceDate: '2025-01-03',
      lines: [{ productId: 2, quantity: 2, unitCostPaise: 8000, taxPaise: 800 }]
    };
    const receipts = await Promise.all([
      requestA('/api/supplier-receipts', receiptBody, 'supplier-1'),
      requestB('/api/supplier-receipts', receiptBody, 'supplier-1')
    ]);
    assert.equal(receipts[0].status, 201);
    assert.equal(receipts[1].status, 201);
    assert.deepEqual(await receipts[0].json(), await receipts[1].json());
    assert.equal((await repoB.read()).products[1].stock, stock + 2);

    const saleResponse = await requestA('/api/orders', { items: [{ id: 2, qty: 1 }], paymentMode: 'cash' });
    assert.equal(saleResponse.status, 201);
    const sale = await saleResponse.json();
    const returns = await Promise.all([
      requestA('/api/orders/' + sale.id + '/return', { reason: 'Damaged', restock: false }, 'ret-a'),
      requestB('/api/orders/' + sale.id + '/return', { reason: 'Damaged', restock: false }, 'ret-b')
    ]);
    assert.deepEqual(returns.map(response => response.status).sort(), [201, 409]);
    const state = await repoB.read();
    assert.equal(state.saleReturns[0].taxReviewDraft.invoiceNumber, 'INV-' + sale.id);
    assert.equal(state.products[1].stock, stock + 1);
    assert.equal(history.verify(state).stock[1].onHand, stock + 1);
    await assert.rejects(tillB.query('DELETE FROM khatastock.sale_returns'), /append-only/);
  });

  await t.test('restores a logical backup and reconciles stock, Khata, invoices and retry keys', async t => {
    const restoreName = name + '_restored';
    const restoreUrl = new URL(url);
    restoreUrl.pathname = '/' + restoreName;
    const restoredPool = createPool(restoreUrl.href);
    const backupDir = await mkdtemp(path.join(tmpdir(), 'khatastock-recovery-'));
    t.after(async () => {
      await restoredPool.end();
      await admin.query('DROP DATABASE IF EXISTS ' + restoreName);
      await rm(backupDir, { recursive: true, force: true });
    });
    await admin.query('CREATE DATABASE ' + restoreName);
    await migrate(restoredPool);

    const backupFile = path.join(backupDir, 'backup.json');
    async function cli(target, command, ...args) {
      const { stdout } = await promisify(execFile)(process.execPath, ['scripts/database.js', command, ...args], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, KHATASTOCK_DATABASE_URL: target.href }
      });
      return JSON.parse(stdout);
    }
    const backupReport = await cli(url, 'backup', backupFile);
    const source = await repository.read();
    const saved = JSON.parse(await readFile(backupFile, 'utf8'));
    assert.deepEqual(saved, source);
    const restored = createRepository(restoredPool);
    const damaged = structuredClone(saved);
    damaged.movements[0].onHand++;
    await assert.rejects(restored.importSnapshot(damaged), /Rebuilt movements differs/);
    await cli(restoreUrl, 'import', backupFile);
    assert.deepEqual(await cli(restoreUrl, 'verify'), backupReport);
    assert.deepEqual(await restored.read(), source);
    await assert.rejects(restoredPool.query('DELETE FROM khatastock.journal'), /append-only/);

    const request = await listen(restored, t);
    const checkout = await request('/api/orders',
      { items: [{ id: 1, qty: 1 }], customerId: 1, paymentMode: 'khata' }, 'rollback-sale');
    const settlement = await request('/api/customers/1/settle', { amount: '50.05' }, 'receipt-1');
    assert.equal(checkout.status, 201);
    assert.equal(settlement.status, 201);
    assert.equal((await checkout.json()).id, source.operations.find(row => row.key === 'rollback-sale').response.body.id);
    assert.equal((await settlement.json()).settlement.id, source.nextSettlementId - 1);
    assert.deepEqual(await restored.read(), source);

    const key = randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(key).digest();
    const accounts = new Map([['qa-manager', { staff: { id: 'qa-manager', role: 'manager' }, hash }]]);
    const signedRequest = await listen(restored, t, accounts);
    const session = await signedRequest('/api/staff/session', { id: 'qa-manager', key });
    assert.equal(session.status, 200);
    const cookie = session.headers.get('set-cookie').split(';')[0];
    const cancel = await signedRequest('/api/orders/' + (source.operations.find(row => row.key === 'rollback-sale').response.body.id) + '/cancel', {}, undefined, cookie);
    assert.equal(cancel.status, 200);
    const { auditLog } = await createRepository(restoredPool).read();
    assert.deepEqual([auditLog[0].action, auditLog[0].staffId, auditLog[0].role],
      ['ORDER_CANCELLED', 'qa-manager', 'manager']);

    t.diagnostic('HTTP_RESULT ' + JSON.stringify({
      scenario: 'PostgreSQL logical backup restore', reconciled: true, checkoutReplay: 201,
      settlementReplay: 201, counts: backupReport.counts, history: backupReport.history
    }));
  });

  await t.test('isolates overlapping IDs and commits paired transfers once across two stores', async t => {
    const defaultSnapshot = await repository.read();
    const north = repository.forStore('north');
    const south = repository.forStore('south');
    const southFixture = structuredClone(fixture);
    southFixture.products[0].name = 'South rice';
    southFixture.customers[0].name = 'South retail';
    await north.importSnapshot(fixture);
    await south.importSnapshot(southFixture);
    const northOpening = await north.read();
    const southOpening = await south.read();

    const credentials = [
      { id: 'transfer-manager', role: 'manager', storeIds: ['north', 'south'] },
      { id: 'north-manager', role: 'manager', storeIds: ['north'] },
      { id: 'north-cashier', role: 'cashier', storeIds: ['north', 'south'] },
      { id: 'north-accountant', role: 'accountant', storeIds: ['north'] }
    ].map(staff => ({ staff, key: randomBytes(32).toString('hex') }));
    const { configuredAccounts } = require('../lib/staff-sessions');
    const accounts = configuredAccounts(JSON.stringify(credentials.map(({ staff, key }) =>
      ({ ...staff, keyHash: createHash('sha256').update(key).digest('hex') }))));
    const first = await listen(repository, t, accounts);
    const second = await listen(createRepository(tillB), t, accounts);
    async function signIn(request, index) {
      const { staff, key } = credentials[index];
      const response = await request('/api/staff/session', { id: staff.id, key });
      assert.equal(response.status, 200);
      return response.headers.get('set-cookie').split(';')[0];
    }
    const [managerA, managerB, northManager, cashier, accountant] = await Promise.all([
      signIn(first, 0), signIn(second, 0), signIn(first, 1), signIn(first, 2), signIn(first, 3)
    ]);
    const transferPath = '/api/stock-transfers';
    const outgoing = { destinationStoreId: 'south', productId: 1, destinationProductId: 1, quantity: 1 };
    const names = await Promise.all(['north', 'south'].map(async id => {
      const response = await first('/api/products', null, null, managerA, id);
      assert.equal(response.status, 200);
      return (await response.json())[0].name;
    }));
    assert.deepEqual(names, ['Demo rice', 'South rice']);
    assert.equal((await first('/api/products', null, null, northManager, 'south')).status, 403);
    const forecastPath = '/api/reports/demand-forecast';
    const reorderPath = '/api/reports/reorder-suggestions?leadTimeDays=7';
    const ageingPath = '/api/reports/khata-ageing';
    const assistantPath = '/api/assistant?question=khata-ageing&customerId=1';
    assert.equal((await first(forecastPath, null, null, northManager, 'south')).status, 403);
    assert.equal((await first(reorderPath, null, null, northManager, 'south')).status, 403);
    assert.equal((await first(ageingPath, null, null, northManager, 'south')).status, 403);
    assert.equal((await first(assistantPath, null, null, northManager, 'south')).status, 403);
    for (const [id, name] of [['north', 'Demo rice'], ['south', 'South rice']]) {
      const response = await first(forecastPath, null, null, managerA, id);
      assert.equal(response.status, 200);
      const forecast = await response.json();
      assert.equal(forecast.storeId, id);
      assert.deepEqual(forecast.products[0], { productId: 1, sku: 'DEMO-01', name, forecastUnits: null });
      const reorder = await first(reorderPath, null, null, managerA, id);
      assert.equal(reorder.status, 200);
      const suggestions = await reorder.json();
      assert.equal(suggestions.storeId, id);
      assert.deepEqual(suggestions.products[0], {
        ...forecast.products[0], sellableUnits: 1, leadTimeDemandUnits: null, suggestedOrderUnits: null
      });
    }
    assert.equal((await first('/orders/1001/invoice', null, null, northManager, 'south')).status, 403);
    assert.equal((await first('/api/admin/export', null, null, accountant, 'south')).status, 403);
    assert.deepEqual(await (await first('/api/admin/export', null, null, accountant)).json(), northOpening);
    assert.equal((await first(transferPath, outgoing, 'forbidden', northManager)).status, 403);
    assert.equal((await first(transferPath, outgoing, 'forbidden', cashier)).status, 403);
    assert.equal((await first(transferPath, outgoing, null, managerA)).status, 400);
    assert.equal((await first(transferPath, { ...outgoing, quantity: 2 }, 'held', managerA)).status, 409);
    assert.equal((await first(transferPath, { ...outgoing, destinationProductId: 2 }, 'sku', managerA)).status, 409);
    assert.deepEqual(await north.read(), northOpening);
    assert.deepEqual(await south.read(), southOpening);

    await tillA.query(`
      CREATE FUNCTION khatastock.fail_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.store_id = 'south' THEN
          RAISE EXCEPTION 'Synthetic destination write failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER fail_transfer BEFORE UPDATE ON khatastock.store
      FOR EACH ROW EXECUTE FUNCTION khatastock.fail_transfer();
    `);
    try {
      assert.equal((await first(transferPath, outgoing, 'move-rice', managerA)).status, 500);
      assert.deepEqual(await north.read(), northOpening);
      assert.deepEqual(await south.read(), southOpening);
    } finally {
      await tillA.query('DROP TRIGGER fail_transfer ON khatastock.store; DROP FUNCTION khatastock.fail_transfer()');
    }

    const duplicates = await Promise.all([
      first(transferPath, outgoing, 'move-rice', managerA), second(transferPath, outgoing, 'move-rice', managerB)
    ]);
    assert.deepEqual(duplicates.map(response => response.status), [201, 201]);
    const [receipt, replay] = await Promise.all(duplicates.map(response => response.json()));
    assert.deepEqual(receipt, replay);
    assert.equal((await first(transferPath, { ...outgoing, quantity: 2 }, 'move-rice', managerA)).status, 409);
    const [northAfter, southAfter] = await Promise.all([north.read(), south.read()]);
    assert.deepEqual(history.verify(northAfter).stock[0], { id: 1, onHand: 2, held: 2, sellable: 0 });
    assert.deepEqual(history.verify(southAfter).stock[0], { id: 1, onHand: 4, held: 2, sellable: 2 });
    assert.deepEqual([northAfter, southAfter].map(db =>
      db.movements.filter(row => row.kind === 'stock_transfer').map(row => [row.referenceId, row.onHand, row.held])),
    [[[receipt.id, -1, 0]], [[receipt.id, 1, 0]]]);
    assert.deepEqual([northAfter, southAfter].map(db => [db.auditLog[0].action, db.auditLog[0].staffId]),
      [['STOCK_TRANSFER_OUT', 'transfer-manager'], ['STOCK_TRANSFER_IN', 'transfer-manager']]);

    const fromSouth = await first(transferPath, { ...outgoing, destinationStoreId: 'north' }, 'move-rice', managerA, 'south');
    assert.equal(fromSouth.status, 201);
    const oil = { ...outgoing, productId: 2, destinationProductId: 2 };
    const opposite = await Promise.all([
      first(transferPath, oil, 'move-oil', managerA),
      second(transferPath, { ...oil, destinationStoreId: 'north' }, 'move-oil', managerB, 'south')
    ]);
    assert.deepEqual(opposite.map(response => response.status), [201, 201]);
    for (const [id, repo] of [['north', north], ['south', south]]) {
      const verified = history.verify(await repo.read());
      assert.deepEqual(verified.stock, history.verify(northOpening).stock);
      const sale = await first('/api/orders', {
        items: [{ id: 1, qty: 1 }], customerId: 1, paymentMode: 'khata'
      }, 'same-checkout-key', managerA, id);
      assert.equal(sale.status, 201);
      assert.equal((await sale.json()).id, 1001);
    }
    for (const [id, product] of [['north', 'Demo rice'], ['south', 'South rice']]) {
      const invoice = await first('/orders/1001/invoice', null, null, managerA, id);
      assert.equal(invoice.status, 200);
      assert.ok((await invoice.text()).includes(product));
    }
    const payment = await first('/api/customers/1/settle', { amount: '50.05' }, 'north-ageing-payment', managerA, 'north');
    assert.equal(payment.status, 201);
    const beforeAgeing = await Promise.all([north.read(), south.read()]);
    for (const [id, name, receivablePaise] of [['north', 'Demo Retail', 5495], ['south', 'South retail', 10500]]) {
      const response = await first(ageingPath, null, null, managerA, id);
      assert.equal(response.status, 200);
      const ageing = await response.json();
      assert.equal(ageing.storeId, id);
      assert.equal(ageing.totals.receivablePaise, receivablePaise);
      assert.deepEqual(ageing.accounts[0], {
        customerId: 1, name, balancePaise: receivablePaise, receivablePaise, creditPaise: 0,
        bucketsPaise: { '0-30': receivablePaise, '31-60': 0, '61-90': 0, '91+': 0, unaged: 0 }
      });
      const assistant = await first(assistantPath, null, null, managerA, id);
      assert.equal(assistant.status, 200);
      const answer = await assistant.json();
      assert.equal(answer.storeId, id);
      assert.equal(answer.facts.receivablePaise, receivablePaise);
      assert.deepEqual(answer.citations, [
        { type: 'customer', recordId: 1, path: '/api/customers', storeId: id },
        { type: 'khata-ageing-row', recordId: 1, path: ageingPath, storeId: id }
      ]);
    }
    assert.deepEqual(await Promise.all([north.read(), south.read()]), beforeAgeing);
    assert.deepEqual(await repository.read(), defaultSnapshot);
  });

  await t.test('reconciles both CSV opening previews through the native importer and bills a reference sale', async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'khatastock-csv-import-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const root = path.join(__dirname, '..');
    const key = randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(key).digest();
    const accounts = new Map([['opening-manager', {
      staff: { id: 'opening-manager', role: 'manager', storeIds: ['source-a', 'source-b'] }, hash
    }]]);
    const request = await listen(repository, t, accounts);
    const login = await request('/api/staff/session', { id: 'opening-manager', key });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    for (const source of ['source-a', 'source-b']) {
      const sourceDir = path.join(root, 'fixtures/opening-v1', source);
      const inputs = await Promise.all(openingFiles.map(file => readFile(path.join(sourceDir, file))));
      const cli = (...args) => promisify(execFile)(process.execPath, args, {
        cwd: root, env: { ...process.env, KHATASTOCK_DATABASE_URL: url.href, KHATASTOCK_STORE_ID: source }
      }).then(({ stdout }) => stdout);
      const report = JSON.parse(await cli('scripts/import-preview.js', sourceDir));
      const json = await cli('scripts/import-preview.js', sourceDir, '--snapshot');
      const file = path.join(directory, source + '.json');
      await writeFile(file, json);
      const expected = JSON.parse(json);
      const imported = JSON.parse(await cli('scripts/database.js', 'import', file));
      assert.deepEqual(imported, reconcile(expected));
      const store = createRepository(tillB, source);
      history.seed(expected);
      assert.deepEqual(await store.read(), expected);
      const verified = JSON.parse(await cli('scripts/database.js', 'verify'));
      assert.equal(verified.counts.products, report.totals.products);
      assert.equal(verified.counts.customers, report.totals.customers);
      assert.deepEqual(verified.history.stock, report.stock.map(({ id, onHand, held, sellable }) => ({ id, onHand, held, sellable })));
      assert.deepEqual(verified.history.accounts, report.khata.map(({ id, balancePaise }) => ({ id, balancePaise })));
      assert.deepEqual(verified.history.accounts.map(row => row.balancePaise), [12525, -5005]);
      assert.deepEqual(verified.history.stock.map(row => [row.onHand, row.held, row.sellable]), [[3, 2, 1], [12, 0, 12]]);
      assert.deepEqual(verified.history.stock.reduce((totals, row) => [
        totals[0] + row.onHand, totals[1] + row.held, totals[2] + row.sellable
      ], [0, 0, 0]), [report.totals.onHand, report.totals.held, report.totals.sellable]);
      const balances = verified.history.accounts.map(row => row.balancePaise);
      assert.equal(balances.filter(balance => balance > 0).reduce((sum, balance) => sum + balance, 0), report.totals.duePaise);
      assert.equal(-balances.filter(balance => balance < 0).reduce((sum, balance) => sum + balance, 0), report.totals.creditPaise);
      assert.equal(balances.reduce((sum, balance) => sum + balance, 0), report.totals.netPaise);
      await assert.rejects(cli('scripts/database.js', 'import', file), /already initialized/);
      assert.deepEqual(await store.read(), expected);

      const response = await request('/api/orders', {
        items: [{ id: 10, qty: 1 }], customerId: 101, paymentMode: 'khata'
      }, 'opening-reference-sale', cookie, source);
      assert.equal(response.status, 201);
      const sale = await response.json();
      assert.equal(sale.total, 105);
      const invoice = await request('/orders/' + sale.id + '/invoice', null, null, cookie, source);
      assert.equal(invoice.status, 200);
      assert.match(await invoice.text(), /Pilot rice, 1 kg/);
      const after = await store.read();
      assert.deepEqual(history.verify(after).stock[0], { id: 10, onHand: 2, held: 2, sellable: 0 });
      assert.deepEqual(history.verify(after).accounts.map(row => row.balancePaise), [23025, -5005]);
      assert.deepEqual(await Promise.all(openingFiles.map(file => readFile(path.join(sourceDir, file)))), inputs);
    }
  });
});
