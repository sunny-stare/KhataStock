const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const { parseArgs } = require('node:util');
const defaultOrigin = 'https://f21eg6js3g.execute-api.ap-south-1.amazonaws.com';
const samples = [];
const cases = [];
const nonce = randomBytes(8).toString('hex');

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    origin: { type: 'string' }, version: { type: 'string' }, revision: { type: 'string' }
  } });
  const target = new URL(values.origin ?? defaultOrigin);
  if (target.origin === 'null' || target.protocol !== 'https:' ||
      ![target.origin, target.origin + '/'].includes(target.href) || positionals.length > 1) {
    throw new Error('Use an HTTPS origin and at most one output filename.');
  }
  const verifyBuild = values.origin !== undefined || values.version !== undefined || values.revision !== undefined;
  if (verifyBuild && (!values.version || !/^[a-f0-9]{40}$/.test(values.revision ?? ''))) {
    throw new Error('Supply both --version and --revision to verify the deployed build.');
  }
  const publicOrigin = target.origin;
  const build = verifyBuild ? { version: values.version, revision: values.revision } : undefined;
  function verifyHeaders(response) {
    if (!build) return;
    assert.equal(response.headers.get('x-khatastock-version'), build.version, 'deployed package version');
    assert.equal(response.headers.get('x-khatastock-revision'), build.revision, 'deployed revision');
  }
  let sessionCookie;
  const started = new Date().toISOString();
  async function request(name, route, expected = 200, body, key) {
    const method = body === undefined ? 'GET' : 'POST';
    const headers = sessionCookie ? { cookie: sessionCookie } : {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (key) headers['idempotency-key'] = nonce + '-' + key;
    const split = route.includes('?') ? '&' : '?';
    const startTime = performance.now();
    try {
      const response = await fetch(publicOrigin + route + split + 'run=' + nonce + '-' + randomBytes(4).toString('hex'),
        { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(12000) });
      verifyHeaders(response);
      if (!sessionCookie) sessionCookie = response.headers.get('set-cookie').split(';')[0];
      const content = Buffer.from(await response.arrayBuffer());
      const status = response.status;
      const sample = { name, method, status, expected, ms: +(performance.now() - startTime).toFixed(2) };
      samples.push(sample);
      assert.equal(status, expected, name);
      const data = (response.headers.get('content-type') || '').includes('application/json')
        ? JSON.parse(content) : content;
      return data;
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) samples.push({
        name, method, expected, status: null, ms: +(performance.now() - startTime).toFixed(2), error: error.name
      });
      throw error;
    }
  }
  const stock = async (name) => {
    const { stock, reserved, sellable } = (await request(name, '/api/products')).find(product => product.id === 1);
    return [stock, reserved, sellable];
  };
  const balance = async (name) => (await request(name, '/api/customers')).customers.find(customer => customer.id === 1).balance;
  const cart = { items: [{ id: 1, qty: 1 }], customerId: 1, paymentMode: 'khata', status: 'pending' };
  const root = await request('register HTML', '/');
  assert.match(root.toString(), /KhataStock/);
  if (build) {
    const badge = root.toString().match(/class="version-pill">([^<]+)</)?.[1];
    assert.equal(badge, 'v' + build.version, 'version badge');
    assert.deepEqual(await request('database health', '/healthz'), { status: 'ok', ...build });
    await request('public export denied', '/api/admin/export', 403);
  }
  await request('register JavaScript', '/js/app.js');
  await request('register CSS', '/css/style.css');
  assert.deepEqual(await stock('stock before sale'), [3, 2, 1]);
  assert.equal(await balance('Khata before sale'), 0);
  const preview = await request('invoice preview', '/api/pricing/preview', 200, cart);
  assert.deepEqual([preview.totals.total, preview.totals.tax], [105, 5]);
  const sale = await request('checkout', '/api/orders', 201, cart, 'checkout');
  assert.deepEqual([sale.id, sale.total, sale.tax], [1001, 105, 5]);
  assert.deepEqual(await request('checkout retry', '/api/orders', 201, cart, 'checkout'), sale);
  assert.equal((await request('dispatch', '/api/orders/1001/dispatch', 200, {})).status, 'completed');
  await request('repeat dispatch conflict', '/api/orders/1001/dispatch', 409, {});
  await request('oversell conflict', '/api/orders', 409, cart, 'oversell');
  assert.deepEqual(await stock('stock after checkout'), [2, 2, 0]);
  assert.equal(await balance('Khata after checkout'), 105);
  const invoice = await request('original invoice', '/orders/1001/invoice');
  assert.match(invoice.toString(), /₹105\.00/);
  const settlement = await request('partial settlement', '/api/customers/1/settle', 201, { amount: '50.05' }, 'settlement');
  assert.deepEqual(await request('settlement retry', '/api/customers/1/settle', 201, { amount: '50.05' }, 'settlement'), settlement);
  assert.equal(await balance('Khata after settlement'), 54.95);
  assert.deepEqual(await request('invoice reprint', '/orders/1001/invoice'), invoice);
  assert.equal((await request('cancel checkout', '/api/orders/1001/cancel', 200, {})).status, 'cancelled');
  assert.deepEqual(await stock('stock after cancellation'), [3, 2, 1]);
  assert.equal(await balance('Khata after cancellation'), -50.05);
  cases.push(...samples);

  const fresh = await fetch(publicOrigin + '/api/products', { signal: AbortSignal.timeout(12000) });
  verifyHeaders(fresh);
  assert.equal(fresh.status, 200);
  assert.equal((await fresh.json())[0].sellable, 1);
  const setCookie = fresh.headers.get('set-cookie');
  assert.match(setCookie, /; Secure\b/i);
  assert.match(setCookie, /; HttpOnly\b/i);
  assert.match(setCookie, /; SameSite=Strict\b/i);
  const freshCookie = setCookie.split(';')[0];
  assert.notEqual(freshCookie, sessionCookie);
  const options = { headers: { cookie: freshCookie }, signal: AbortSignal.timeout(12000) };
  const account = await fetch(publicOrigin + '/api/customers', options);
  verifyHeaders(account);
  assert.equal(account.status, 200);
  assert.equal((await account.json()).customers[0].balance, 0);
  const order = await fetch(publicOrigin + '/api/orders/1001', options);
  verifyHeaders(order);
  assert.equal(order.status, 404);

  const readRoutes = ['/api/products', '/api/customers', '/api/orders/1001', '/orders/1001/invoice'];
  await Promise.all(readRoutes.map(async (route, i) => {
    for (let iteration = 0; iteration < 10; iteration++) await request('read workload ' + (i + 1), route);
  }));
  const evidence = {
    build, freshSessionVerified: true,
    started, finished: new Date().toISOString(), client: `${os.platform()} ${os.release()} Node ${process.version}`,
    environment: 'AWS Mumbai HTTP API, Lambda Node 22, DynamoDB isolated cookie sessions',
    scenario: { saleId: sale.id, totalPaise: 10500, gstPaise: 500, settledBalancePaise: 5495,
      finalStock: [3, 2, 1], finalBalancePaise: -5005,
      invoiceSha256: createHash('sha256').update(invoice).digest('hex'), invoiceIdentical: true },
    workflow: summarize(cases), readWorkload: summarize(samples.slice(cases.length)), overall: summarize(samples), samples
  };
  if (positionals[0]) fs.writeFileSync(positionals[0], JSON.stringify(evidence, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ ...evidence, samples: undefined }));
}

function summarize(rows) {
  const latencies = rows.map(row => row.ms).sort((a, b) => a - b);
  const percentile = (fraction) => latencies[Math.ceil(latencies.length * fraction) - 1];
  const statuses = {};
  for (const row of rows) statuses[row.status ?? 'networkError'] = (statuses[row.status ?? 'networkError'] ?? 0) + 1;
  return { requests: rows.length, statuses,
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: latencies.at(-1),
    unexpectedErrors: rows.filter(row => row.status !== row.expected).length,
    serverErrors: rows.filter(row => row.status >= 500).length };
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
