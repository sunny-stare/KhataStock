const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { isDeepStrictEqual } = require('node:util');
const { gzipSync } = require('node:zlib');
const { createApp } = require('../server');
const config = require('../config');
const history = require('../lib/history');
const createPool = require('../lib/postgres/pool');
const createRepository = require('../lib/postgres/repository');
const migrate = require('../lib/postgres/migrate');
const { configuredAccounts } = require('../lib/staff-sessions');
const { checksum, input, makeSeed } = require('./v09-load-seed');

const rate = 15;
const timeoutMs = 5000;
const readRoutes = [
  ['catalog', '/api/products', 'till-a'],
  ['customers', '/api/customers', 'till-b'],
  ['invoice', '/orders/1001/invoice', 'accountant'],
  ['dashboard', '/api/reports/dashboard', 'manager'],
  ['reorder', '/api/reports/reorder-suggestions?leadTimeDays=7', 'manager']
];
const writeTypes = ['checkout', 'settlement', 'checkout-retry', 'settlement-retry', 'dispatch'];
const roles = { 'till-a': 'cashier', 'till-b': 'cashier', manager: 'manager', accountant: 'accountant' };
const paise = amount => Math.round(amount * 100);
const round = ms => Math.round(ms * 100) / 100;
const sha256 = value => createHash('sha256').update(value).digest('hex');

function cart(productId, customerId) {
  return { items: [{ id: productId, qty: 1 }], customerId, paymentMode: 'khata', status: 'pending' };
}

async function startRegister(repository) {
  const staff = Object.entries(roles).map(([id, role]) => ({ id, role, key: randomBytes(32).toString('hex') }));
  const accounts = configuredAccounts(JSON.stringify(staff.map(({ id, role, key }) =>
    ({ id, role, keyHash: sha256(key) }))));
  const app = createApp(repository, null, accounts);
  app.set('env', 'test');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const cookies = {};
  async function request(route, { actor, body, key, timeout = timeoutMs } = {}) {
    const response = await fetch(base + route, {
      method: body === undefined ? 'GET' : 'POST',
      signal: AbortSignal.timeout(timeout),
      headers: {
        ...(actor && { Cookie: cookies[actor] }),
        ...(body !== undefined && { 'Content-Type': 'application/json', 'X-KhataStock-Request': '1' }),
        ...(key && { 'Idempotency-Key': key })
      },
      ...(body !== undefined && { body: JSON.stringify(body) })
    });
    return { status: response.status, headers: response.headers, raw: await response.text() };
  }
  const close = () => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
  try {
    for (const { id, key } of staff) {
      const response = await request('/api/staff/session', { body: { id, key } });
      assert.equal(response.status, 200);
      assert.equal(JSON.parse(response.raw).staff.id, id);
      cookies[id] = response.headers.get('set-cookie').split(';')[0];
    }
    return { request, close };
  } catch (error) {
    await close();
    throw error;
  }
}

function schedule(seconds, measured) {
  let readIndex = 0;
  let writeIndex = 0;
  return Array.from({ length: seconds * rate }, (_, index) => {
    const offsetMs = index * 1000 / rate;
    if (!measured || index % 5 !== 4) {
      const [name, route, actor] = readRoutes[readIndex++ % readRoutes.length];
      return { index, offsetMs, name, route, actor, expected: 200 };
    }
    const name = writeTypes[writeIndex % writeTypes.length];
    const group = Math.floor(writeIndex++ / writeTypes.length);
    const productId = 2 + group % (input.products - 1);
    const customerId = 2 + group % (input.customers - 1);
    const actor = group % 2 === 0 ? 'till-a' : 'till-b';
    const common = { index, offsetMs, name, actor, group, productId, customerId };
    if (name.startsWith('checkout')) {
      return { ...common, route: '/api/orders', body: cart(productId, customerId), key: 'checkout-' + group, expected: 201 };
    }
    if (name.startsWith('settlement')) {
      return { ...common, route: '/api/customers/' + customerId + '/settle',
        body: { amount: '50.05', mode: 'cash' }, key: 'settlement-' + group, expected: 201 };
    }
    return { ...common, route: '/api/orders/:id/dispatch', body: {}, expected: 200 };
  });
}

async function runSchedule(request, seconds, measured) {
  const started = new Date().toISOString();
  const jobs = new Map();
  const start = performance.now();
  const tasks = schedule(seconds, measured).map(job => {
    const original = job.name === 'dispatch' ? jobs.get('checkout-' + job.group) : undefined;
    const task = measure(job, start, request, original);
    if (job.name === 'checkout') jobs.set(job.key, task);
    return task;
  });
  const results = await Promise.all(tasks);
  return { started, finished: new Date().toISOString(), results };
}

async function measure(job, start, request, original) {
  const offset = start + job.offsetMs;
  const { index, offsetMs, name, route, actor, group, expected } = job;
  const sample = { index, offsetMs: round(offsetMs), kind: group === undefined ? 'read' : 'write',
    name, route, actor, group, expected, status: null };
  await delay(Math.max(0, Math.ceil(offset - performance.now())));
  try {
    const target = original ? route.replace(':id', (await original).receipt?.id ?? '') : route;
    sample.route = target;
    const remaining = Math.floor(timeoutMs - (performance.now() - offset));
    if (original && !target.match(/\/\d+\/dispatch$/)) {
      sample.error = 'missing-checkout-receipt';
    } else if (remaining <= 0) {
      sample.error = 'schedule-deadline';
    } else {
      sample.sendDelayMs = round(performance.now() - offset);
      const { status, raw } = await request(target, { actor, body: job.body, key: job.key, timeout: remaining });
      sample.status = status;
      sample.ms = round(performance.now() - offset);
      if (sample.ms > timeoutMs) sample.error = 'TimeoutError';
      if (status === expected && sample.kind === 'write') {
        return { job, sample, receipt: JSON.parse(raw) };
      }
    }
  } catch (error) {
    sample.error = error.name;
  }
  sample.ms ??= round(performance.now() - offset);
  return { job, sample };
}

function summarize(samples) {
  const sorted = samples.map(({ ms }) => ms).sort((a, b) => a - b);
  const percentile = p => sorted[Math.ceil(sorted.length * p) - 1];
  return {
    count: samples.length, p50Ms: percentile(0.50), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
    unexpectedStatuses: samples.filter(row => row.status !== null && row.status !== row.expected).length,
    serverErrors: samples.filter(row => row.status >= 500).length,
    requestErrors: samples.filter(row => row.error).length,
    timeouts: samples.filter(row => row.error === 'TimeoutError' || row.error === 'schedule-deadline').length,
    dropped: samples.filter(row => row.error === 'schedule-deadline' || row.error === 'missing-checkout-receipt').length
  };
}

async function waitForDatabaseIdle(pool) {
  const deadline = performance.now() + 60_000;
  while (pool.waitingCount || pool.idleCount !== pool.totalCount) {
    if (performance.now() >= deadline) throw new Error('Database workload did not drain before reconciliation');
    await delay(50);
  }
}

function reconcile(before, after, otherBefore, otherAfter, results) {
  const failures = [];
  const check = (label, actual, expected) => {
    if (!isDeepStrictEqual(actual, expected)) failures.push(label);
  };
  const expected = history.current(before);
  const accepted = new Map();
  const byId = rows => new Map(rows.map(row => [row.id, row]));
  const newOrderIds = new Set();
  const newSettlementIds = new Set();
  const dispatched = new Set();
  const orders = byId(after.orders);
  const settlements = byId(after.settlements);
  const operations = new Map(after.operations.map(entry => [entry.key, entry]));

  for (const { job, receipt } of results) {
    if (!receipt) continue;
    if (job.name === 'dispatch') {
      dispatched.add(receipt.id);
      check('dispatch ' + job.group, [receipt.id, receipt.status],
        [accepted.get('checkout-' + job.group)?.id, 'completed']);
    } else if (accepted.has(job.key)) {
      check('replayed receipt ' + job.key, receipt, accepted.get(job.key));
    } else {
      accepted.set(job.key, receipt);
      check('stored keyed response ' + job.key, operations.get(job.key)?.response, { status: 201, body: receipt });
      const account = expected.journal[job.customerId - 1];
      if (job.name.startsWith('checkout')) {
        newOrderIds.add(receipt.id);
        check('checkout ' + job.key, [receipt.customerId, receipt.paymentMode, receipt.status, paise(receipt.total),
          receipt.items?.map(({ id, qty }) => [id, qty])], [job.customerId, 'khata', 'pending', 10500, [[job.productId, 1]]]);
        expected.movements[job.productId - 1].onHand--;
        account.billed += 10500;
      } else {
        const settlement = receipt.settlement;
        newSettlementIds.add(settlement?.id);
        check('settlement ' + job.key, [settlement?.customerId, paise(settlement?.amount)], [job.customerId, 5005]);
        check('stored settlement ' + job.key, settlements.get(settlement?.id), settlement);
        account.settled += 5005;
      }
    }
  }
  for (const [key, receipt] of accepted) {
    if (key.startsWith('checkout-')) {
      check('stored checkout ' + key, orders.get(receipt.id),
        { ...receipt, status: dispatched.has(receipt.id) ? 'completed' : 'pending' });
    }
  }
  check('distinct receipt IDs', newOrderIds.size + newSettlementIds.size, accepted.size);
  check('order count', after.orders.length, before.orders.length + newOrderIds.size);
  check('settlement count', after.settlements.length, before.settlements.length + newSettlementIds.size);
  check('operation count', after.operations.length, before.operations.length + accepted.size);
  check('audit count', after.auditLog.length, before.auditLog.length + accepted.size + dispatched.size);
  check('historical orders', before.orders.every(row => isDeepStrictEqual(row, orders.get(row.id))), true);
  check('historical settlements', before.settlements.every(row => isDeepStrictEqual(row, settlements.get(row.id))), true);
  check('stock and Khata deltas', history.current(after), expected);
  check('untouched store', otherAfter, otherBefore);

  let rebuilt;
  try {
    rebuilt = history.verify(after);
    check('rebuilt balances vs persisted balances', rebuilt.accounts, after.customers.map(row =>
      ({ id: row.id, balancePaise: paise(row.balance) })));
    check('movement count', rebuilt.stockMovements, before.movements.length + newOrderIds.size);
    check('journal count', rebuilt.journalEntries, before.journal.length + newOrderIds.size + newSettlementIds.size);
  } catch (error) {
    failures.push(error.message);
  }

  return {
    passed: failures.length === 0, failures,
    orders: { before: before.orders.length, after: after.orders.length, acknowledged: newOrderIds.size },
    settlements: { before: before.settlements.length, after: after.settlements.length, acknowledged: newSettlementIds.size },
    dispatched: dispatched.size,
    stock: after.products.map((row, index) => ({
      id: row.id, openingOnHand: before.products[index].stock, expectedOnHand: expected.movements[index].onHand,
      onHand: row.stock, held: row.reserved, sellable: row.stock - row.reserved
    })),
    khata: after.customers.map((row, index) => {
      const { opening, billed, settled } = expected.journal[index];
      return { id: row.id, priorBalancePaise: paise(before.customers[index].balance),
        expectedBalancePaise: opening + billed - settled, balancePaise: paise(row.balance),
        billedPaise: paise(row.totalBilled), settledPaise: paise(row.totalSettled) };
    }),
    history: rebuilt && { journalEntries: rebuilt.journalEntries, stockMovements: rebuilt.stockMovements,
      operationKeys: rebuilt.operationKeys },
    comparisonStoreUnchanged: isDeepStrictEqual(otherBefore, otherAfter)
  };
}

async function referenceSale(request, repository, before) {
  async function call(route, options) {
    const { status, raw } = await request(route, options);
    return { status, body: JSON.parse(raw) };
  }
  const body = cart(1, 1);
  const options = ['till-a', 'till-b'].map(actor => ({ actor, body, key: 'reference-' + actor }));
  const attempts = await Promise.all(options.map(option => call('/api/orders', option)));
  assert.deepEqual(attempts.map(row => row.status).sort(), [201, 409]);
  const winner = attempts.findIndex(row => row.status === 201);
  const sale = attempts[winner].body;
  assert.equal(paise(sale.total), 10500);
  assert.equal(paise(sale.tax), 500);
  assert.deepEqual(await call('/api/orders', options[winner]), attempts[winner]);
  const invoiceRoute = '/orders/' + sale.id + '/invoice';
  const originalInvoice = await request(invoiceRoute, { actor: 'accountant' });
  assert.equal(originalInvoice.status, 200);
  const settle = { actor: 'manager', key: 'reference-settlement', body: { amount: '50.05' } };
  const settlement = await call('/api/customers/1/settle', settle);
  assert.equal(settlement.status, 201);
  assert.deepEqual(await call('/api/customers/1/settle', settle), settlement);

  const rate = config.tax.hsnSlabs['1006'];
  try {
    config.tax.hsnSlabs['1006'] = 12;
    const preview = await call('/api/pricing/preview', { actor: 'manager', body: cart(2, 1) });
    assert.equal(paise(preview.body.totals.tax), 1200);
    const reprint = await request(invoiceRoute, { actor: 'accountant' });
    assert.equal(reprint.status, 200);
    assert.equal(reprint.raw, originalInvoice.raw);
  } finally {
    config.tax.hsnSlabs['1006'] = rate;
  }

  const after = await repository.read();
  const rebuilt = history.verify(after);
  const stock = rebuilt.stock.find(row => row.id === 1);
  const account = after.customers.find(row => row.id === 1);
  assert.deepEqual(stock, { id: 1, onHand: 2, held: 2, sellable: 0 });
  assert.deepEqual([paise(account.totalBilled), paise(account.totalSettled), paise(account.balance)], [10500, 5005, 5495]);
  for (const [collection, delta] of Object.entries({ orders: 1, settlements: 1, journal: 2, movements: 1, operations: 2 })) {
    assert.equal(after[collection].length - before[collection].length, delta, collection);
  }
  return { passed: true, raceStatuses: attempts.map(row => row.status), checkoutReplay: 201, settlementReplay: 201,
    stock, totalPaise: 10500, gstPaise: 500, balancePaise: 5495, reprintIdentical: true,
    invoiceSha256: sha256(originalInvoice.raw) };
}

async function run(admin, adminUrl, seeds, runNumber, settings, versions) {
  const name = 'khatastock_v09_' + randomBytes(8).toString('hex');
  const url = new URL(adminUrl);
  url.pathname = '/' + name;
  const pool = createPool(url.href);
  let created = false;
  let register;
  try {
    await admin.query('CREATE DATABASE ' + name);
    created = true;
    await migrate(pool);
    const repository = createRepository(pool);
    const comparison = repository.forStore(input.stores[1]);
    await repository.importSnapshot(seeds[0]);
    await comparison.importSnapshot(seeds[1]);
    const before = await repository.read();
    const otherBefore = await comparison.read();
    register = await startRegister(repository);
    console.log('Run ' + runNumber + ' warming up for ' + settings.warmupSeconds + ' seconds');
    const warmup = await runSchedule(register.request, settings.warmupSeconds, false);
    console.log('Run ' + runNumber + ' scheduling ' + settings.seconds * rate + ' measured requests');
    const measured = await runSchedule(register.request, settings.seconds, true);
    const samples = measured.results.map(row => row.sample);
    const reads = summarize(samples.filter(row => row.kind === 'read'));
    const writes = summarize(samples.filter(row => row.kind === 'write'));
    // A client timeout does not cancel a PostgreSQL transaction already in flight.
    await waitForDatabaseIdle(pool);
    const after = await repository.read();
    const otherAfter = await comparison.read();
    const reconciliation = reconcile(before, after, otherBefore, otherAfter, measured.results);
    let reference;
    try {
      reference = await referenceSale(register.request, repository, after);
    } catch (error) {
      reference = { passed: false, failure: error.code || error.name };
    }
    const passed = [reads, writes].every(row => !row.unexpectedStatuses && !row.requestErrors) &&
      reads.count === settings.seconds * 12 && writes.count === settings.seconds * 3 &&
      reads.p95Ms <= 500 && writes.p95Ms <= 1000 && reconciliation.passed && reference.passed;
    return {
      report: { run: runNumber, passed, ...versions, settings, seedInput: input,
        seedSha256: seeds.map(checksum), started: measured.started, finished: measured.finished,
        warmup: summarize(warmup.results.map(row => row.sample)), reads, writes, reconciliation, reference },
      samples: [...warmup.results.map(row => ({ phase: 'warmup', ...row.sample })),
        ...samples.map(row => ({ phase: 'measured', ...row }))]
    };
  } finally {
    try {
      if (register) await register.close();
    } finally {
      try {
        await pool.end();
      } finally {
        if (created) await admin.query('DROP DATABASE ' + name);
      }
    }
  }
}

async function main() {
  const [destination, mode, ...extra] = process.argv.slice(2);
  if (!destination || (mode !== undefined && mode !== '--smoke') || extra.length) {
    throw new Error('Usage: node scripts/v09-load.js <new-results-directory> [--smoke]');
  }
  const adminUrl = process.env.KHATASTOCK_TEST_DATABASE_URL;
  if (!adminUrl || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(adminUrl).hostname)) {
    throw new Error('Set KHATASTOCK_TEST_DATABASE_URL to a disposable local PostgreSQL server');
  }
  const settings = mode === '--smoke'
    ? { runs: 1, seconds: 5, warmupSeconds: 2, rate, timeoutMs }
    : { runs: 3, seconds: 180, warmupSeconds: 30, rate, timeoutMs };
  const admin = createPool(adminUrl);
  try {
    const { rows: [database] } = await admin.query('SHOW server_version');
    assert.match(database.server_version, /^17\./, 'The v0.9 workload targets PostgreSQL 17');
    const versions = {
      revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      runnerSha256: sha256(await readFile(__filename)),
      generatorSha256: sha256(await readFile(path.join(__dirname, 'v09-load-seed.js'))),
      node: process.version, postgres: database.server_version, os: os.platform() + ' ' + os.release(),
      arch: os.arch(), cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, memoryBytes: os.totalmem(),
      topology: 'Loopback client and one Express instance in one Node process; one local PostgreSQL server'
    };
    await mkdir(destination);
    const seeds = input.stores.map(makeSeed);
    for (let index = 1; index <= settings.runs; index++) {
      const { report, samples } = await run(admin, adminUrl, seeds, index, settings, versions);
      await writeFile(path.join(destination, 'run-' + index + '.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
      await writeFile(path.join(destination, 'run-' + index + '.jsonl.gz'),
        gzipSync(samples.map(row => JSON.stringify(row)).join('\n') + '\n'), { flag: 'wx' });
      console.log(JSON.stringify({ run: index, passed: report.passed, reads: report.reads, writes: report.writes,
        reconciliation: report.reconciliation.failures, reference: report.reference }));
      if (!report.passed) process.exitCode = 1;
    }
  } finally {
    await admin.end();
  }
}

main().catch(error => {
  console.error(error.code && !(error instanceof assert.AssertionError)
    ? 'Workload failed (' + error.code + ')' : error.message);
  process.exitCode = 1;
});
