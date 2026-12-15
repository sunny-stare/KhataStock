const inventory = require('../inventory');
const ledger = require('../ledger');
const invoice = require('../invoice');

const collections = {
  products: 'products',
  customers: 'customers',
  orders: 'orders',
  settlements: 'settlements',
  auditLog: 'audit_log'
};

function positiveId(value) {
  return ['number', 'string'].includes(typeof value) && /^\d+$/.test(String(value)) &&
    Number.isSafeInteger(Number(value)) && Number(value) > 0;
}

function prepare(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('Expected a store object');
  const db = { ...source };
  for (const name of Object.keys(collections)) {
    db[name] ??= [];
    if (!Array.isArray(db[name])) throw new Error('Expected a collection: ' + name);
    const ids = new Set();
    for (const row of db[name]) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid record in ' + name);
      if (name === 'auditLog') continue;
      if (!positiveId(row.id) || ids.has(Number(row.id))) throw new Error('Invalid or duplicate ID in ' + name);
      ids.add(Number(row.id));
    }
  }
  for (const [counter, name, initial] of [
    ['nextOrderId', 'orders', 1001], ['nextSettlementId', 'settlements', 501]
  ]) {
    const last = db[name].reduce((max, row) => Math.max(max, row.id), 0);
    db[counter] ??= Math.max(initial, last + 1);
    if (!Number.isSafeInteger(db[counter]) || db[counter] <= last) throw new Error('Invalid ' + counter);
  }
  return db;
}

function money(record, fields, encode) {
  const result = { ...record };
  for (const field of fields) {
    const value = record[field];
    if (value == null) continue;
    if (!encode) {
      if (!Number.isSafeInteger(value)) throw new Error('Invalid stored paise for ' + field);
      result[field] = value / 100;
      continue;
    }
    const paise = Math.round(value * 100);
    if (typeof value !== 'number' || !Number.isSafeInteger(paise) || paise / 100 !== value) {
      throw new Error('Expected exact paise for ' + field);
    }
    result[field] = paise;
  }
  return result;
}

// Known monetary keys use integer paise in PostgreSQL JSONB. Optional keys and
// other metadata round-trip unchanged, including absent legacy GST snapshots.
function convert(name, record, encode) {
  switch (name) {
    case 'products':
      return money(record, ['price'], encode);
    case 'customers':
      return money(record, ['creditLimit', 'openingBalance', 'totalBilled', 'totalSettled', 'balance'], encode);
    case 'settlements':
      return money(record, ['amount'], encode);
    case 'orders': {
      const order = money(record, ['subtotal', 'discount', 'tax', 'total'], encode);
      if (Array.isArray(record.items)) order.items = record.items.map(row => money(row, ['price'], encode));
      if (record.pricingSnapshot?.version === 1) {
        const snapshot = record.pricingSnapshot;
        order.pricingSnapshot = money(snapshot, ['cgst', 'sgst'], encode);
        if (Array.isArray(snapshot.lines)) {
          order.pricingSnapshot.lines = snapshot.lines.map(row => money(row, ['gross', 'discount', 'taxable', 'tax'], encode));
        }
      }
      return order;
    }
    default:
      return record;
  }
}

function reconcile(db) {
  return {
    counts: Object.fromEntries(Object.keys(collections).map(name => [name, db[name].length])),
    stock: db.products.map(product => ({
      id: product.id,
      onHand: Number(product.stock || 0),
      held: Number(product.reserved || 0),
      sellable: inventory.getSellableStock(product)
    })),
    balances: ledger.listCustomers(db).map(({ id, balance }) => ({ id, balance })),
    invoices: db.orders.map(order => {
      const { rows, lineGstSource, ...totals } = invoice.computeInvoiceFigures(order);
      const version = order.pricingSnapshot?.version;
      const hasSnapshot = version === 1 && Array.isArray(order.pricingSnapshot.lines) &&
        order.pricingSnapshot.lines.length === rows.length;
      return {
        id: order.id,
        ...totals,
        provenance: hasSnapshot ? 'snapshot' : (lineGstSource || 'calculated'),
        lineGst: rows.map(({ gstPercent, lineTax }) => ({ gstPercent, lineTax }))
      };
    })
  };
}

module.exports = { collections, prepare, convert, reconcile };
