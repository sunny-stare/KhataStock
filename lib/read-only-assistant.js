const dates = require('./dates');
const inventory = require('./inventory');
const orders = require('./orders');
const { getKhataAgeing } = require('./khata-ageing');

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

function sellableStock(db, productId) {
  const product = inventory.find(db.products || [], productId);
  if (!product) return null;
  const sellableUnits = inventory.getSellableStock(product);
  return {
    answer: `Product #${productId} has ${sellableUnits} sellable units.`,
    facts: { onHandUnits: Number(product.stock || 0), heldUnits: Number(product.reserved || 0), sellableUnits },
    citations: [{ type: 'product', recordId: product.id, path: '/api/products' }]
  };
}

function billStatus(db, orderId) {
  const order = orders.get(db, orderId);
  if (!order) return null;
  const status = order.returnId ? 'returned' : order.status || 'completed';
  const paise = Math.round(order.total * 100);
  const totalPaise = typeof order.total === 'number' && Number.isSafeInteger(paise) ? paise : null;
  const total = totalPaise === null ? 'Its saved total is unavailable.' : `Its saved total is ${rupees.format(totalPaise / 100)}.`;
  return {
    answer: `Bill #${orderId} has recorded status ${status}. ${total}`,
    facts: { status, totalPaise, currency: 'INR', date: dates.normalizeDateKey(order.date) || null },
    citations: [{ type: 'order', recordId: order.id, path: `/api/orders/${orderId}` }]
  };
}

function khataAgeing(db, customerId) {
  const report = getKhataAgeing(db);
  const account = report.accounts.find(row => Number(row.customerId) === customerId);
  if (!account) return null;
  const { balancePaise, receivablePaise, creditPaise, bucketsPaise } = account;
  return {
    answer: `Khata account #${customerId} has ${rupees.format(receivablePaise / 100)} outstanding and ${rupees.format(creditPaise / 100)} in credit.`,
    facts: { asOf: report.asOf, currency: report.currency, balancePaise, receivablePaise, creditPaise, bucketsPaise },
    citations: [
      { type: 'customer', recordId: account.customerId, path: '/api/customers' },
      { type: 'khata-ageing-row', recordId: account.customerId, path: '/api/reports/khata-ageing' }
    ]
  };
}

const assistantQuestions = new Map([
  ['sellable-stock', { idParameter: 'productId', answer: sellableStock }],
  ['bill-status', { idParameter: 'orderId', answer: billStatus }],
  ['khata-ageing', { idParameter: 'customerId', answer: khataAgeing }]
]);

module.exports = { assistantQuestions };
