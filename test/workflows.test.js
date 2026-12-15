const test = require('node:test');
const assert = require('node:assert/strict');
const inventory = require('../lib/inventory');
const orders = require('../lib/orders');
const ledger = require('../lib/ledger');
const dates = require('../lib/dates');
const reports = require('../lib/reports');
const pricing = require('../lib/pricing');

test('flat coupon shares add up to the billed discount and net amount', () => {
  const items = ['1006', '0405', '0902'].map(hsn => ({ price: 100, qty: 1, hsn }));
  const bill = pricing.computeTotals(items, 'FLAT50');
  const sum = field => pricing.round2(bill.lines.reduce((n, line) => n + line[field], 0));
  assert.equal(sum('discount'), 50);
  assert.equal(sum('taxable'), 250);
  assert.equal(sum('net'), bill.total);
});

test('credit limit refusal leaves the account intact and excess settlement becomes credit', () => {
  const db = { customers: [{ id: 1, creditLimit: 100, totalBilled: 80 }], nextSettlementId: 1 };
  const before = structuredClone(db);
  assert.equal(ledger.chargeOrderToKhata(db, 1, 20.01).ok, false);
  assert.deepEqual(db, before);
  assert.equal(ledger.chargeOrderToKhata(db, 1, 20).ok, true);
  assert.equal(ledger.recordSettlement(db, 1, '100.05').customer.balance, -0.05);
});

test('preview and checkout resolve stored prices and reject malformed lines', () => {
  const catalog = [{ id: 1, price: 125 }];
  for (const qty of [0, -1, '2x', 1.5, true, null]) {
    assert.ok(inventory.resolveItems(catalog, [{ id: 1, qty }]).error);
  }
  assert.equal(inventory.resolveItems(catalog, [{ id: 1, qty: 1, price: 0 }]).items[0].price, 125);
});

test('last sellable unit, duplicate demand, cancellation and Khata reversal', () => {
  const products = [{ id: 1, stock: 3, reserved: 2 }];
  const items = [{ id: 1, qty: 1 }];
  const customer = { id: 1, totalBilled: 50 };
  const db = { products, customers: [customer], orders: [
    { id: 7, items, customerId: 1, paymentMode: 'khata', total: 50 }
  ] };
  assert.equal(inventory.check(products, items.concat(items)).ok, false);
  assert.equal(inventory.check(products, items).ok, true);
  inventory.reserve(products, items);
  assert.equal(inventory.check(products, items).ok, false);
  assert.equal(orders.cancel(db, 7).ok, true);
  assert.equal(orders.cancel(db, 7).ok, false);
  assert.deepEqual(products, [{ id: 1, stock: 3, reserved: 2 }]);
  assert.equal(customer.balance, 0);
});

test('settlements add numeric paise and reject invalid input without mutation', () => {
  const customer = { id: 1, totalSettled: 100, totalBilled: 300 };
  const db = { customers: [customer], nextSettlementId: 1 };
  assert.equal(ledger.recordSettlement(db, 1, '50.05').settlement.amount, 50.05);
  assert.equal(customer.totalSettled, 150.05);
  assert.equal(customer.balance, 149.95);
  const before = structuredClone(db);
  for (const amount of ['NaN', '0.001', -1, 0, Infinity, true, [], '1e3']) {
    assert.equal(ledger.recordSettlement(db, 1, amount).ok, false);
  }
  assert.deepEqual(db, before);
});

test('inclusive ranges and newest first across months and years', () => {
  const db = { orders: ['31/12/2025', '01/01/2026', '01/02/2026', '31/01/2026']
    .map((date, id) => ({ date, id })) };
  assert.deepEqual(orders.list(db).map(o => o.id), [2, 3, 1, 0]);
  assert.deepEqual(orders.list(db, { from: '2025-12-31', to: '31/01/2026' }).map(o => o.id), [3, 1, 0]);
  assert.equal(dates.normalizeDateKey('31/02/2026'), '');
  assert.equal(dates.getFiscalYear('01/04/2026'), 'FY26-27');
});

test('missing legacy line GST requires review even if the billed total matches', () => {
  const order = { items: [{ price: 100, qty: 1, hsn: '1508' }],
    subtotal: 100, discount: 0, tax: 12, total: 112 };
  const report = reports.getGstReconciliation({ orders: [order] });
  assert.equal(report.rows[0].lineGstSource, 'unavailable');
  assert.equal(report.mismatchCount, 1);
});
