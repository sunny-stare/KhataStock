const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const { chromium } = require('playwright');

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
    await activate(page, '[aria-label="Increase quantity for Demo rice"]');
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
    await activate(page, '#tab-orders');
    await tabTo(page, '#orders a[href="/orders/1001/invoice"]');
    const [invoice] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('Enter')]);
    await invoice.locator('.grand').filter({ hasText: '105.00' }).waitFor();
    await checkWidth(invoice);
    await invoice.evaluate(() => { window.print = () => { window.printRequested = true; }; });
    await activate(invoice, '#print-invoice');
    assert.ok(await invoice.evaluate(() => window.printRequested));
    console.log('Keyboard sale, dispatch, settlement and invoice print passed at width', width);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
