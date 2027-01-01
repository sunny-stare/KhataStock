const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, readFile, rmdir, unlink, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const config = require('../config');
const history = require('../lib/history');
const invoice = require('../lib/invoice');
const createPool = require('../lib/postgres/pool');
const createRepository = require('../lib/postgres/repository');
const { configuredAccounts } = require('../lib/staff-sessions');
const { createApp } = require('../server');
const { checksum, input, makeSeed } = require('./v09-load-seed');

const exec = promisify(execFile);
const [sourceStore, destinationStore] = input.stores;
const repoRoot = path.join(__dirname, '..');
const recoveryTargetMs = 15 * 60_000;
const unexpectedRecoveryTargetMs = 30 * 60_000;
const lossWindowTargetMs = 5 * 60_000;
const now = () => new Date().toISOString();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const checkout = { items: [{ id: 1, qty: 1 }], customerId: 1, paymentMode: 'khata', status: 'pending' };

async function databaseCommand(url, storeId, command, file) {
  const { stdout } = await exec(process.execPath, ['scripts/database.js', command, ...(file ? [file] : [])], {
    cwd: repoRoot,
    env: { ...process.env, KHATASTOCK_DATABASE_URL: url, KHATASTOCK_STORE_ID: storeId },
    timeout: 120_000
  });
  return JSON.parse(stdout);
}

async function withDatabase(admin, adminUrl, task) {
  const name = 'khatastock_v09_restore_' + randomBytes(8).toString('hex');
  const url = new URL(adminUrl);
  url.pathname = '/' + name;
  const connection = url.href;
  await admin.query('CREATE DATABASE ' + name);
  const pool = createPool(connection);
  try {
    return await task(connection, createRepository(pool), name);
  } finally {
    try {
      await pool.end();
    } finally {
      await admin.query('DROP DATABASE ' + name);
    }
  }
}

async function withRegister(repository, task) {
  const staff = [
    { id: 'till-a', role: 'cashier', storeIds: [sourceStore] },
    { id: 'till-b', role: 'cashier', storeIds: [sourceStore] },
    { id: 'manager', role: 'manager', storeIds: input.stores },
    { id: 'accountant', role: 'accountant', storeIds: input.stores }
  ].map(profile => ({ ...profile, key: randomBytes(32).toString('hex') }));
  const accounts = configuredAccounts(JSON.stringify(staff.map(({ key, ...profile }) =>
    ({ ...profile, keyHash: sha256(key) }))));
  const app = createApp(repository, null, accounts);
  app.set('env', 'test');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const cookies = {};
  async function request(route, { actor, store = sourceStore, body, key } = {}) {
    const response = await fetch(base + route, {
      method: body === undefined ? 'GET' : 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: {
        ...(actor && { Cookie: cookies[actor], 'X-KhataStock-Store': store }),
        ...(body !== undefined && { 'Content-Type': 'application/json', 'X-KhataStock-Request': '1' }),
        ...(key && { 'Idempotency-Key': key })
      },
      ...(body !== undefined && { body: JSON.stringify(body) })
    });
    return { status: response.status, raw: Buffer.from(await response.arrayBuffer()), headers: response.headers };
  }
  try {
    for (const { id, key } of staff) {
      const { status, headers } = await request('/api/staff/session', { body: { id, key } });
      assert.equal(status, 200, 'staff sign-in');
      cookies[id] = headers.get('set-cookie').split(';')[0];
    }
    return await task(request);
  } finally {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
}

async function post(request, route, options) {
  const { status, raw } = await request(route, options);
  return { status, body: JSON.parse(raw) };
}

async function readInvoices(request, orderId) {
  const routes = [[sourceStore, orderId], [destinationStore, 1001]];
  return Promise.all(routes.map(async ([store, id]) => {
    const response = await request('/orders/' + id + '/invoice', { actor: 'accountant', store });
    assert.equal(response.status, 200, store + ' invoice');
    return response.raw;
  }));
}

async function recordTransactions(request) {
  const transfer = { route: '/api/stock-transfers', options: {
    actor: 'manager', key: 'recovery-transfer',
    body: { destinationStoreId: destinationStore, productId: 2, destinationProductId: 2, quantity: 3 }
  } };
  transfer.receipt = await post(request, transfer.route, transfer.options);
  assert.equal(transfer.receipt.status, 201);
  const contenders = ['till-a', 'till-b'].map(actor => ({
    route: '/api/orders', options: { actor, key: 'recovery-sale-' + actor, body: checkout }
  }));
  const attempts = await Promise.all(contenders.map(item => post(request, item.route, item.options)));
  const raceStatuses = attempts.map(attempt => attempt.status);
  assert.deepEqual([...raceStatuses].sort(), [201, 409]);
  const winner = attempts.findIndex(attempt => attempt.status === 201);
  const sale = { ...contenders[winner], receipt: attempts[winner] };
  const { id, total, tax } = sale.receipt.body;
  assert.deepEqual([total, tax], [105, 5]);
  assert.deepEqual(await post(request, sale.route, sale.options), sale.receipt);
  const settlement = { route: '/api/customers/1/settle', options: {
    actor: 'manager', key: 'recovery-settlement', body: { amount: '50.05', mode: 'cash' }
  } };
  settlement.receipt = await post(request, settlement.route, settlement.options);
  assert.equal(settlement.receipt.status, 201);
  assert.deepEqual(await post(request, settlement.route, settlement.options), settlement.receipt);
  const dispatch = await post(request, '/api/orders/' + id + '/dispatch', { actor: 'till-a', body: {} });
  const lastAcknowledgedWrite = now();
  assert.deepEqual([dispatch.status, dispatch.body.status], [200, 'completed']);
  const invoices = await readInvoices(request, id);
  return { operations: [transfer, sale, settlement], id, invoices, raceStatuses, lastAcknowledgedWrite,
    faultDetected: now() };
}

function summarizeStore(snapshot, report, backupSha256, transferId) {
  const rebuilt = history.verify(snapshot);
  assert.deepEqual(rebuilt, report.history);
  for (const customer of snapshot.customers) {
    const account = rebuilt.accounts.find(row => row.id === customer.id);
    assert.equal(account.balancePaise, Math.round(customer.balance * 100));
  }
  const invoiceSha256 = checksum(snapshot.orders.map(order => sha256(invoice.render(order))));
  const stockTotals = rebuilt.stock.reduce((totals, row) => ({
    onHand: totals.onHand + row.onHand, held: totals.held + row.held, sellable: totals.sellable + row.sellable
  }), { onHand: 0, held: 0, sellable: 0 });
  return {
    counts: report.counts, stockTotals, khataBalancePaise: rebuilt.accounts.reduce((sum, row) => sum + row.balancePaise, 0),
    journalEntries: rebuilt.journalEntries, stockMovements: rebuilt.stockMovements, operationKeys: rebuilt.operationKeys,
    referenceStock: rebuilt.stock.slice(0, 2), referenceAccount: rebuilt.accounts[0],
    pairedMovements: snapshot.movements.filter(row => row.kind === 'stock_transfer' && row.referenceId === transferId),
    backupSha256, reconciliationSha256: checksum(report), invoiceSha256
  };
}

async function capture(admin, adminUrl, seeds, temporary, unexpectedLoss) {
  return withDatabase(admin, adminUrl, async (url, repository, name) => {
    await databaseCommand(url, sourceStore, 'migrate');
    for (const [index, store] of input.stores.entries()) {
      await repository.forStore(store).importSnapshot(seeds[index]);
    }
    const scenario = await withRegister(repository, recordTransactions);
    // The sole source app is stopped. Also fence all new backup connections at the database.
    await admin.query('ALTER DATABASE ' + name + ' SET default_transaction_read_only = on');
    const backupCutoff = now();
    const fence = createPool(url);
    try {
      const { rows: [row] } = await fence.query('SHOW transaction_read_only');
      assert.equal(row.transaction_read_only, 'on');
    } finally {
      await fence.end();
    }

    const transferId = scenario.operations[0].receipt.body.id;
    const stores = [];
    for (const id of input.stores) {
      const file = path.join(temporary, id + '.json');
      const report = await databaseCommand(url, id, 'backup', file);
      const bytes = await readFile(file);
      const snapshot = JSON.parse(bytes);
      assert.deepEqual(snapshot, await repository.forStore(id).read(), id + ' fenced source');
      stores.push({ id, file, report, snapshot, summary: summarizeStore(snapshot, report, sha256(bytes), transferId) });
    }
    const [source, destination] = stores.map(store => store.summary);
    for (const [index, movement] of [source.pairedMovements, destination.pairedMovements].entries()) {
      assert.deepEqual(movement, [{ entityId: 2, kind: 'stock_transfer', referenceId: transferId,
        onHand: index === 0 ? -3 : 3, held: 0 }]);
    }
    assert.deepEqual(source.referenceStock[0], { id: 1, onHand: 2, held: 2, sellable: 0 });
    assert.equal(source.referenceAccount.balancePaise, 5495);
    assert.deepEqual([source.counts.orders, source.counts.settlements, source.operationKeys], [1001, 251, 3]);
    assert.deepEqual([destination.counts.orders, destination.counts.settlements, destination.operationKeys], [1000, 250, 0]);
    assert.equal(source.stockTotals.onHand + destination.stockTotals.onHand,
      seeds.flatMap(seed => seed.products).reduce((sum, row) => sum + row.stock, 0) - 1);
    const backupCompleted = now();
    let loss;
    if (unexpectedLoss) {
      await admin.query('ALTER DATABASE ' + name + ' RESET default_transaction_read_only');
      await delay(3000);
      const options = {
        actor: 'manager', store: destinationStore, key: 'recovery-after-checkpoint',
        body: { amount: '25.00', mode: 'cash' }
      };
      const route = '/api/customers/2/settle';
      const receipt = await withRegister(repository, request => post(request, route, options));
      const acknowledgedAt = now();
      assert.equal(receipt.status, 201);
      const current = await repository.forStore(destinationStore).read();
      assert.ok(current.operations.some(operation => operation.key === options.key));
      assert.equal(current.settlements.length, destination.counts.settlements + 1);
      const faultDetected = now();
      loss = { route, options, receipt, acknowledgedAt, faultDetected,
        elapsedSinceCutoffMs: Date.parse(faultDetected) - Date.parse(backupCutoff) };
      // withDatabase removes the disposable source. This scenario keeps only
      // the earlier two-store backup and the acknowledged receipt.
    }
    return { scenario, stores, backupCutoff, backupCompleted, loss };
  });
}

async function reconcileAfterCutoff(request, repository, backup) {
  const { route, options, receipt } = backup.loss;
  const destination = repository.forStore(destinationStore);
  const before = await destination.read();
  assert.ok(!before.operations.some(operation => operation.key === options.key), 'post-checkpoint key was absent');
  const { customerId, amount, id } = receipt.body.settlement;
  assert.ok(!before.settlements.some(entry => entry.id === id), 'post-checkpoint settlement was absent');
  const restored = await post(request, route, options);
  assert.equal(restored.status, 201);
  assert.deepEqual([restored.body.settlement.customerId, restored.body.settlement.amount], [customerId, amount]);
  const recovered = await destination.read();
  assert.deepEqual(await post(request, route, options), restored);
  assert.deepEqual(await destination.read(), recovered, 'reconciled receipt replay preserved the restored store');
  assert.deepEqual(await repository.forStore(sourceStore).read(), backup.stores[0].snapshot);
  assert.equal(recovered.settlements.length, before.settlements.length + 1);
  assert.equal(recovered.operations.length, before.operations.length + 1);
  const account = history.verify(recovered).accounts.find(row => row.id === customerId);
  assert.equal(account.balancePaise, Math.round((before.customers.find(row => row.id === customerId).balance - amount) * 100));
  return { missingAcknowledgedSettlements: 1, restoredSettlements: 1, replaysChangedNoRecords: true,
    recoveredAmountPaise: Math.round(amount * 100), recoveredBalancePaise: account.balancePaise };
}

async function restore(admin, adminUrl, backup, number) {
  const started = now();
  const clock = performance.now();
  return withDatabase(admin, adminUrl, async (url, repository) => {
    await databaseCommand(url, sourceStore, 'migrate');
    for (const store of backup.stores) await databaseCommand(url, store.id, 'import', store.file);
    return withRegister(repository, async request => {
      const original = backup.scenario;
      for (const store of backup.stores) {
        const products = await request('/api/products', { actor: 'accountant', store: store.id });
        assert.equal(products.status, 200, store.id + ' catalog readiness');
        assert.equal(JSON.parse(products.raw).length, store.summary.counts.products);
      }
      const ready = now();
      const reprints = await readInvoices(request, original.id);
      assert.deepEqual(reprints, original.invoices);
      const preview = await post(request, '/api/pricing/preview', { actor: 'manager', body: checkout });
      assert.deepEqual([preview.status, preview.body.totals.tax], [200, 12]);
      const beforeReplay = await Promise.all(backup.stores.map(store => repository.forStore(store.id).read()));
      const replayStatuses = {};
      for (const operation of original.operations) {
        const replay = await post(request, operation.route, operation.options);
        assert.deepEqual(replay, operation.receipt, operation.options.key);
        replayStatuses[operation.options.key] = replay.status;
      }
      const stores = [];
      for (const [index, store] of backup.stores.entries()) {
        const snapshot = await repository.forStore(store.id).read();
        assert.deepEqual(beforeReplay[index], store.snapshot, store.id + ' snapshot before replays');
        assert.deepEqual(snapshot, beforeReplay[index], store.id + ' snapshot after replays');
        const report = await databaseCommand(url, store.id, 'verify');
        assert.deepEqual(report, store.report, store.id + ' CLI reconciliation');
        const summary = summarizeStore(snapshot, report, store.summary.backupSha256, original.operations[0].receipt.body.id);
        assert.deepEqual(summary, store.summary, store.id + ' reconciliation and invoice digests');
        stores.push({ id: store.id, ...summary });
      }
      const postCutoff = backup.loss && await reconcileAfterCutoff(request, repository, backup);
      const reconciled = now();
      const durationMs = Math.round(performance.now() - clock);
      const endToEndMs = backup.loss && Date.parse(reconciled) - Date.parse(backup.loss.faultDetected);
      return { number, passed: backup.loss ? endToEndMs <= unexpectedRecoveryTargetMs : durationMs <= recoveryTargetMs,
        started, ready, reconciled, durationMs, endToEndMs, postCutoff, replayStatuses,
        replaysChangedNoRecords: true, identicalHttpInvoiceSha256: reprints.map(sha256), stores };
    });
  });
}

async function main() {
  const [destination, mode, ...extra] = process.argv.slice(2);
  if (!destination || (mode !== undefined && mode !== '--unexpected-loss') || extra.length) {
    throw new Error('Usage: node scripts/v09-register-recovery.js <new-report.json> [--unexpected-loss]');
  }
  const unexpectedLoss = mode === '--unexpected-loss';
  const adminUrl = process.env.KHATASTOCK_TEST_DATABASE_URL;
  if (!adminUrl || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(adminUrl).hostname)) {
    throw new Error('Set KHATASTOCK_TEST_DATABASE_URL to a disposable local PostgreSQL server');
  }
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'khatastock-v09-recovery-'));
  const admin = createPool(adminUrl);
  const originalTax = config.tax.hsnSlabs['1006'];
  try {
    const { rows: [database] } = await admin.query('SHOW server_version');
    assert.match(database.server_version, /^17\./);
    const seeds = input.stores.map(makeSeed);
    const backup = await capture(admin, adminUrl, seeds, temporary, unexpectedLoss);
    config.tax.hsnSlabs['1006'] = 12;
    const runs = [];
    for (const number of unexpectedLoss ? [1] : [1, 2]) {
      try {
        runs.push(await restore(admin, adminUrl, backup, number));
      } catch (error) {
        runs.push({ number, passed: false, failure: error instanceof assert.AssertionError
          ? error.message.split('\n')[0] : error.code || error.name });
      }
    }
    const { scenario } = backup;
    const report = {
      passed: runs.every(run => run.passed) && (!backup.loss || backup.loss.elapsedSinceCutoffMs <= lossWindowTargetMs),
      recoveryTargetMs: unexpectedLoss ? unexpectedRecoveryTargetMs : recoveryTargetMs,
      ...(backup.loss && { lossWindowTargetMs, elapsedSinceCutoffMs: backup.loss.elapsedSinceCutoffMs }),
      revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', cwd: repoRoot }).trim(),
      runnerSha256: sha256(await readFile(__filename)), node: process.version, postgres: database.server_version,
      os: os.platform() + ' ' + os.release(), seedInput: input, seedSha256: seeds.map(checksum),
      lastAcknowledgedWrite: backup.loss?.acknowledgedAt ?? scenario.lastAcknowledgedWrite,
      faultDetected: backup.loss?.faultDetected ?? scenario.faultDetected,
      backupCutoff: backup.backupCutoff, backupCompleted: backup.backupCompleted, sourceWriteFenceVerified: true,
      raceStatuses: scenario.raceStatuses, referenceInvoiceOrderId: scenario.id, referenceInvoiceTotalPaise: 10500,
      referenceInvoiceGstPaise: 500, referenceSettlementPaise: 5005,
      gstPercentBefore: originalTax, gstPercentAfter: config.tax.hsnSlabs['1006'],
      backupStores: backup.stores.map(store => ({ id: store.id, ...store.summary })), runs
    };
    await writeFile(destination, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ passed: report.passed, runs: runs.map(({ number, durationMs, passed, failure }) =>
      ({ number, durationMs, passed, failure })) }));
    if (!report.passed) process.exitCode = 1;
  } finally {
    config.tax.hsnSlabs['1006'] = originalTax;
    try {
      await admin.end();
    } finally {
      for (const id of input.stores) {
        await unlink(path.join(temporary, id + '.json')).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      await rmdir(temporary);
    }
  }
}

main().catch(error => {
  console.error('Register recovery failed (' + (error.code || error.name) + ')',
    error instanceof assert.AssertionError ? error.message.split('\n')[0] : '');
  process.exitCode = 1;
});
