const { createHash } = require('node:crypto');
const history = require('../lib/history');
const inventory = require('../lib/inventory');
const ledger = require('../lib/ledger');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');

const input = {
  stores: ['default', 'comparison'],
  lastHistoryDate: '2026-12-25',
  historyDays: 90,
  products: 100,
  customers: 100,
  orders: 1000
};

function checksum(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function makeSeed(storeId) {
  const db = {
    nextOrderId: 1001,
    nextSettlementId: 501,
    products: Array.from({ length: input.products }, (_, index) => ({
      id: index + 1, sku: 'LOAD-' + (index + 1), name: 'Synthetic SKU ' + (index + 1),
      category: 'Staples & Grains', unit: 'bag', hsn: '1006', price: 100,
      stock: index === 0 ? 3 : 100, reserved: 2, reorderLevel: 10
    })),
    customers: Array.from({ length: input.customers }, (_, index) => ({
      id: index + 1, name: storeId + ' synthetic account ' + (index + 1),
      type: 'Retail', creditLimit: 5000, openingBalance: 0,
      totalBilled: 0, totalSettled: 0, balance: 0
    })),
    orders: [],
    settlements: [],
    auditLog: []
  };
  history.seed(db);

  for (let index = 0; index < input.orders; index++) {
    const day = Math.floor(index * input.historyDays / input.orders);
    const date = new Date(input.lastHistoryDate);
    date.setUTCDate(date.getUTCDate() - input.historyDays + 1 + day);
    const dateKey = date.toISOString().slice(0, 10);
    const productId = 2 + index % (input.products - 1);
    const customerId = 2 + index % (input.customers - 1);
    const { items } = inventory.resolveItems(db.products, [{ id: productId, qty: 1 }]);
    const totals = pricing.computeTotals(items, '');
    const khata = index % 2 === 0;
    const before = history.current(db);
    if (khata) ledger.chargeOrderToKhata(db, customerId, totals.total);
    inventory.reserve(db.products, items);
    const order = orders.add(db, {
      date: dateKey, items, totals, customer: db.customers[customerId - 1].name,
      customerId, paymentMode: khata ? 'khata' : 'cash'
    });
    history.record(db, before, 'checkout', order.id);
    if (index % 4 === 0) {
      const prior = history.current(db);
      const { settlement } = ledger.recordSettlement(db, customerId, '50.05', 'cash');
      settlement.date = dateKey;
      history.record(db, prior, 'settlement', settlement.id);
    }
  }
  history.verify(db);
  return db;
}

module.exports = { checksum, input, makeSeed };
