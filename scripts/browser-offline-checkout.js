const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const { chromium } = require('playwright');
const { createApp } = require('../server');
const { configuredAccounts } = require('../lib/staff-sessions');
const createPool = require('../lib/postgres/pool');
const createRepository = require('../lib/postgres/repository');
const migrate = require('../lib/postgres/migrate');
const history = require('../lib/history');
const fixture = require('../fixtures/demo.json');

async function openTill(browser, base, staff) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await context.newPage();
  await page.goto(base);
  await signInTill(page, staff);
  return { context, page };
}

async function signInTill(page, staff) {
  await page.locator('#staff-id').fill(staff.id);
  await page.locator('#staff-key').fill(staff.key);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Increase quantity for Demo rice' }).waitFor();
  await page.locator('#customer-select option[value="1"]').waitFor({ state: 'attached' });
}

async function queueLastUnit({ context, page }) {
  await context.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  await page.getByRole('button', { name: 'Increase quantity for Demo rice' }).click();
  await page.locator('#customer-select').selectOption('1');
  await page.locator('#payment-mode').selectOption('khata');
  await page.locator('#place').click();
  await page.locator('#msg').filter({ hasText: 'Order queued in this tab' }).waitFor();
  assert.equal(await page.locator('#msg a').count(), 0);
  assert.equal(await page.locator('#coupon').isDisabled(), true);
}

async function verifySharedSession({ context, page }, base, southStaff, north, south) {
  await page.getByRole('link', { name: /Order History/ }).click();
  const invoiceLink = page.getByRole('link', { name: 'Invoice ↗' });
  await invoiceLink.waitFor();
  const northInvoice = await invoiceLink.getAttribute('href');
  assert.match(northInvoice, /registerStore=north/);
  await page.getByRole('link', { name: /Customer Khata/ }).click();
  await page.locator('#settle-customer').selectOption('1');
  await page.locator('#settle-amount').fill('20.00');

  const secondTab = await context.newPage();
  await secondTab.goto(base);
  await secondTab.getByRole('button', { name: 'Sign out' }).click();
  await signInTill(secondTab, southStaff);
  const sale = await secondTab.request.post(base + '/api/orders', {
    data: { items: [{ id: 1, qty: 1 }], customerId: 1, paymentMode: 'khata' },
    headers: { 'X-KhataStock-Request': '1', 'Idempotency-Key': 'south-browser-sale' }
  });
  assert.equal(sale.status(), 201);
  assert.equal((await sale.json()).id, 1001);
  const before = await Promise.all([north.read(), south.read()]);

  const rejected = page.waitForResponse(response =>
    response.url() === base + '/api/customers/1/settle' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Record Payment Settlement' }).click();
  const response = await rejected;
  assert.equal(response.status(), 403);
  assert.equal((await response.request().allHeaders())['x-khatastock-store'], 'north');
  await page.locator('#khata-msg').filter({ hasText: 'Reload the register' }).waitFor();
  const retrySlots = await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.includes(':settlement')));
  assert.equal(retrySlots.length, 1);
  assert.match(retrySlots[0], /:settlement:north$/);

  const invoiceTab = await context.newPage();
  assert.equal((await invoiceTab.goto(new URL(northInvoice, base).href)).status(), 403);
  await secondTab.getByRole('link', { name: /Order History/ }).click();
  const southInvoiceLink = secondTab.getByRole('link', { name: 'Invoice ↗' });
  await southInvoiceLink.waitFor();
  const southInvoice = await southInvoiceLink.getAttribute('href');
  assert.match(southInvoice, /registerStore=south/);
  assert.equal((await invoiceTab.goto(new URL(southInvoice, base).href)).status(), 200);
  await invoiceTab.getByRole('heading', { name: 'INV-1001' }).waitFor();
  assert.deepEqual(await Promise.all([north.read(), south.read()]), before);
}

async function main() {
  const adminUrl = process.env.KHATASTOCK_TEST_DATABASE_URL;
  if (!adminUrl) throw new Error('Set KHATASTOCK_TEST_DATABASE_URL to a server that permits disposable databases');
  const admin = createPool(adminUrl);
  const name = 'khatastock_offline_' + randomBytes(8).toString('hex');
  const url = new URL(adminUrl);
  url.pathname = '/' + name;
  const pool = createPool(url.href);
  let created = false;
  let server;
  let browser;
  try {
    await admin.query('CREATE DATABASE ' + name);
    created = true;
    await migrate(pool);
    const repository = createRepository(pool);
    const north = repository.forStore('north');
    const south = repository.forStore('south');
    await north.importSnapshot(fixture);
    await south.importSnapshot(fixture);
    const opening = await north.read();
    const southOpening = await south.read();
    const staff = ['till-a', 'till-b'].map(id => ({ id, key: randomBytes(32).toString('hex') }));
    const southStaff = { id: 'till-south', key: randomBytes(32).toString('hex'), storeIds: ['south', 'north'] };
    const accounts = configuredAccounts(JSON.stringify([...staff, southStaff].map(({ id, key, storeIds }) => ({
      id, role: 'cashier', storeIds: storeIds ?? ['north', 'south'], keyHash: createHash('sha256').update(key).digest('hex')
    }))));
    server = createApp(repository, null, accounts).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' });
    const tills = await Promise.all(staff.map(account => openTill(browser, base, account)));
    await Promise.all(tills.map(queueLastUnit));
    assert.deepEqual(await north.read(), opening);
    await fs.mkdir('browser-results', { recursive: true });
    await tills[0].page.locator('.pos-drawer').screenshot({ path: 'browser-results/offline-order-queued.png' });

    const checkoutUrl = base + '/api/orders';
    const submissions = tills.map(() => Promise.withResolvers());
    await Promise.all(tills.map(({ page }, index) =>
      page.route(checkoutUrl, async route => {
        const { resolve, reject } = submissions[index];
        try {
          const response = await route.fetch();
          const request = route.request();
          const attempt = {
            status: response.status(), receipt: await response.json(),
            headers: await request.allHeaders(), payload: request.postDataJSON()
          };
          if (attempt.status === 201) await route.abort('connectionreset');
          else await route.fulfill({ response });
          resolve(attempt);
        } catch (error) {
          reject(error);
        }
      }, { times: 1 })));
    const requests = tills.map(({ page }) => page.waitForRequest(request =>
      request.url() === checkoutUrl && request.method() === 'POST'));
    await Promise.all(tills.map(({ context }) => context.setOffline(false)));
    const [attempts] = await Promise.all([Promise.all(submissions.map(({ promise }) => promise)), Promise.all(requests)]);
    assert.deepEqual(attempts.map(attempt => attempt.status).sort(), [201, 409]);
    const winner = attempts.findIndex(attempt => attempt.status === 201);
    const loser = 1 - winner;
    const { receipt, headers, payload } = attempts[winner];
    const accepted = tills[winner].page;
    const committed = await north.read();
    await accepted.locator('#msg').filter({ hasText: 'Order still queued' }).waitFor();
    const replayed = accepted.waitForResponse(response => response.url() === checkoutUrl && response.request().method() === 'POST');
    await accepted.reload();
    const retry = await replayed;
    assert.equal(retry.status(), 201);
    assert.deepEqual(await retry.json(), receipt);
    await accepted.locator('#msg a').waitFor();
    const rejected = tills[loser].page;
    await rejected.locator('#msg').filter({ hasText: 'Checkout rejected. Demo rice is out of stock' }).waitFor();
    await rejected.reload();
    await rejected.locator('#msg').filter({ hasText: 'Checkout rejected. Demo rice is out of stock' }).waitFor();
    await rejected.locator('#customer-select option[value="1"]').waitFor({ state: 'attached' });
    await rejected.locator('.pos-drawer').screenshot({ path: 'browser-results/offline-order-conflict.png' });
    await rejected.getByRole('button', { name: 'Review rejected order' }).click();
    assert.equal(await rejected.getByRole('spinbutton', { name: 'Quantity for Demo rice' }).inputValue(), '1');
    assert.equal(await rejected.locator('#customer-select').inputValue(), '1');

    const reconciled = history.verify(committed);
    assert.deepEqual(reconciled.stock[0], { id: 1, onHand: 2, held: 2, sellable: 0 });
    assert.equal(reconciled.accounts[0].balancePaise, 10500);
    assert.equal(committed.orders.length, 1);
    assert.equal(committed.operations.length, 1);
    const replay = {
      data: payload,
      headers: Object.fromEntries(['idempotency-key', 'x-khatastock-request', 'x-khatastock-staff', 'x-khatastock-store']
        .map(header => [header, headers[header]]))
    };
    assert.equal(headers['x-khatastock-store'], 'north');
    assert.equal(headers['x-khatastock-staff'], staff[winner].id);
    assert.notEqual(headers['idempotency-key'], attempts[loser].headers['idempotency-key']);
    assert.equal((await retry.request().allHeaders())['idempotency-key'], headers['idempotency-key']);
    const wrongStaff = await rejected.request.post(checkoutUrl, replay);
    assert.equal(wrongStaff.status(), 403);
    assert.deepEqual(await north.read(), committed);
    assert.deepEqual(await south.read(), southOpening);
    console.log('Offline tills returned HTTP 201 and 409. Replay preserved one order, one stock deduction and one Khata debit.');
    await verifySharedSession(tills[winner], base, southStaff, north, south);
    console.log('A stale register tab could neither settle nor open an invoice after a shared-session account switch.');
  } finally {
    try {
      if (browser) await browser.close();
      if (server) await new Promise(resolve => server.close(resolve));
      await pool.end();
      if (created) await admin.query('DROP DATABASE ' + name);
    } finally {
      await admin.end();
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
