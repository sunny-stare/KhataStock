const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const { chromium } = require('playwright');
const { version } = require('../package.json');

process.argv.push('--demo');
process.env.KHATASTOCK_STAFF_ACCOUNTS = '';
const { createApp } = require('../server');

async function tabTo(page, selector) {
  await page.locator(selector).waitFor();
  for (let i = 0; i < 90; i++) {
    if (await page.locator(selector).evaluate(el => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Keyboard could not reach ' + selector);
}

async function activate(page, selector) {
  await tabTo(page, selector);
  await page.keyboard.press('Enter');
}

async function checkWidth(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'Page should fit viewport');
}

async function main() {
  const width = Number(process.argv[2]);
  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' });
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    await page.goto('http://127.0.0.1:' + server.address().port);
    assert.equal(await page.locator('.version-pill').innerText(), 'v' + version);
    await tabTo(page, '#pos-search');
    await page.keyboard.type('DEMO-0');
    await page.keyboard.press('Enter');
    await page.locator('#pos-search-status').filter({ hasText: 'Enter an exact SKU' }).waitFor();
    await page.keyboard.type('DEMO-01');
    await page.keyboard.press('Enter');
    await page.locator('#pos-search-status').filter({ hasText: 'Added one Demo rice' }).waitFor();
    assert.equal(await page.locator('#staff-sign-out').isVisible(), false, 'synthetic demos have no signed-in staff');
    await page.keyboard.type('DEMO-01');
    await page.keyboard.press('Enter');
    await page.locator('#pos-search-status').filter({ hasText: 'No more sellable units of Demo rice' }).waitFor();
    assert.equal(await page.getByRole('spinbutton', { name: 'Quantity for Demo rice' }).inputValue(), '1');
    await tabTo(page, '#customer-select');
    await page.keyboard.press('ArrowDown');
    await tabTo(page, '#payment-mode');
    await page.keyboard.press('End');
    await tabTo(page, '#order-status');
    await page.keyboard.press('End');
    await page.locator('#preview-total').filter({ hasText: '105.00' }).waitFor();
    await checkWidth(page);
    await fs.mkdir('browser-results', { recursive: true });
    await page.screenshot({ path: 'browser-results/register-' + width + '.png', fullPage: true });
    await activate(page, '#place');
    await page.locator('#msg a').waitFor();
    assert.ok(await page.locator('#msg a').evaluate(el => el === document.activeElement));
    await activate(page, '#tab-orders');
    await activate(page, '[data-dispatch-id="1001"]');
    await page.locator('#orders-action-msg').filter({ hasText: 'dispatched' }).waitFor();
    await checkWidth(page);
    await activate(page, '#tab-khata');
    await activate(page, '[data-settle-id="1"]');
    await page.keyboard.type('50.05');
    await activate(page, '#btn-record-settlement');
    await page.locator('#khata-msg').filter({ hasText: '54.95' }).waitFor();
    await checkWidth(page);
    await page.screenshot({ path: 'browser-results/khata-' + width + '.png', fullPage: true });
    await activate(page, '#tab-orders');
    await tabTo(page, '#orders a[href="/orders/1001/invoice"]');
    const [invoice] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('Enter')]);
    await invoice.locator('.grand').filter({ hasText: '105.00' }).waitFor();
    await checkWidth(invoice);
    await invoice.screenshot({ path: 'browser-results/invoice-' + width + '.png', fullPage: true });
    await invoice.evaluate(() => { window.print = () => { window.printRequested = true; }; });
    await activate(invoice, '#print-invoice');
    assert.ok(await invoice.evaluate(() => window.printRequested));
    console.log('Keyboard sale, dispatch, settlement and invoice print passed at width', width);

    await invoice.close();
    await activate(page, '[data-return-id="1001"]');
    await page.locator('#order-return-reason').fill('Pack intact');
    await page.locator('#order-return-stock').selectOption('restock');
    await activate(page, '#order-return-form [type=submit]');
    await page.locator('#orders-action-msg').filter({ hasText: 'Recorded return for order #1001' }).waitFor();
    await activate(page, '[data-review-id="1"]');
    await page.locator('#order-return-review').filter({ hasText: 'Tax review draft for INV-1001' }).waitFor();
    await checkWidth(page);
    await page.screenshot({ path: 'browser-results/return-review-' + width + '.png', fullPage: true });
    await tabTo(page, '#order-return-review a');
    const [specimen] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('Enter')]);
    await specimen.getByRole('heading', { name: 'Credit note specimen' }).waitFor();
    await specimen.getByRole('link', { name: 'INV-1001' }).waitFor();
    await checkWidth(specimen);
    await specimen.screenshot({ path: 'browser-results/credit-note-specimen-' + width + '.png', fullPage: true });
    await specimen.close();

    await activate(page, '#tab-audit');
    await page.locator('#supplier-code').fill('demo-1');
    await page.locator('#supplier-name').fill('Synthetic Supplier');
    await page.locator('#supplier-invoice').fill('SI-001');
    await page.locator('#supplier-date').fill('2025-01-03');
    await activate(page, '#receipt-add-line');
    await page.locator('#receipt-lines [name=productId]').selectOption('1');
    await page.locator('#receipt-lines [name=quantity]').fill('2');
    await page.locator('#receipt-lines [name=unitCost]').fill('80');
    await page.locator('#receipt-lines [name=tax]').fill('8');
    await activate(page, '#supplier-receipt-form [type=submit]');
    await page.locator('#supplier-receipt-result').filter({ hasText: '₹168.00' }).waitFor();
    await checkWidth(page);
    await page.screenshot({ path: 'browser-results/supplier-receipt-' + width + '.png', fullPage: true });
    console.log('Return, tax review and supplier receipt passed at width', width);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
