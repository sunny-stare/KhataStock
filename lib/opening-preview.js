const parseCsv = require('./opening-csv');
const config = require('../config');

const format = 'khatastock-opening-v1';
const columns = {
  'products.csv': {
    required: ['product_id', 'sku', 'name', 'category', 'unit', 'hsn', 'price_inr'],
    optional: ['reorder_level']
  },
  'stock.csv': { required: ['sku', 'on_hand'], optional: ['held'] },
  'khata.csv': {
    required: ['customer_id', 'name', 'credit_limit_inr', 'opening_balance_inr', 'balance_basis'],
    optional: ['type']
  }
};

function readRows(file, source, errors) {
  if (source == null) {
    errors.push({ file, row: 1, message: 'Could not read a UTF-8 CSV file' });
    return null;
  }
  const { rows, error } = parseCsv(source);
  if (error) {
    errors.push({ file, ...error });
    return null;
  }
  const header = rows.shift() ?? { row: 1, cells: [] };
  const { required, optional } = columns[file];
  const allowed = new Set([...required, ...optional]);
  const issues = [
    ...required.filter(field => !header.cells.includes(field)).map(field => `Missing column ${field}`),
    ...new Set(header.cells.map((field, index) => {
      if (!allowed.has(field)) return `Unexpected column ${field || '(blank)'}`;
      if (header.cells.indexOf(field) !== index) return `Duplicate column ${field}`;
      return null;
    }).filter(Boolean))
  ];
  for (const message of issues) errors.push({ file, row: header.row, message });
  if (issues.length) return null;

  return rows.flatMap(({ row, cells }) => {
    if (cells.length !== header.cells.length) {
      errors.push({ file, row, message: `Expected ${header.cells.length} fields; found ${cells.length}` });
      return [];
    }
    return [{ row, fields: Object.fromEntries(header.cells.map((field, index) => [field, cells[index]])) }];
  });
}

function whole(value, minimum = 0) {
  const number = Number(value);
  if (/^[0-9]+$/.test(value) && Number.isSafeInteger(number) && number >= minimum) return number;
}

function paise(value, signed = false) {
  const match = /^(-?)([0-9]{1,10})(?:\.([0-9]{1,2}))?$/.exec(value);
  if (!match || (!signed && match[1])) return;
  const [, sign, rupees, fraction = ''] = match;
  const amount = Number(rupees) * 100 + Number(fraction.padEnd(2, '0'));
  return sign && amount ? -amount : amount;
}

function textField(value) {
  return value && !/\p{Cc}/u.test(value);
}

function validateRow(file, row, fields, seen, errors) {
  const issue = (field, message) => errors.push({ file, row, field, message });
  const read = (field, value, message) => {
    if (value === undefined) issue(field, message);
    return value;
  };
  const unique = (field, key) => {
    if (key === undefined) return;
    const prior = seen[field].get(key);
    if (prior != null) issue(field, `Duplicate value first seen on line ${prior}`);
    else seen[field].set(key, row);
  };

  if (file === 'khata.csv') {
    const id = read('customer_id', whole(fields.customer_id, 1), 'Use a positive integer customer ID');
    const name = fields.name;
    const type = fields.type || 'Retail';
    const creditLimitPaise = read('credit_limit_inr', paise(fields.credit_limit_inr), 'Use a positive INR limit with up to two decimal places');
    const balancePaise = read('opening_balance_inr', paise(fields.opening_balance_inr, true), 'Use signed INR with up to two decimal places');
    if (creditLimitPaise === 0) issue('credit_limit_inr', 'Use a positive credit limit');
    if (!['Retail', 'Wholesale'].includes(type)) issue('type', 'Use Retail or Wholesale');
    if (fields.balance_basis !== 'opening_only') issue('balance_basis', 'Use opening_only for a cutoff balance without imported history');
    if (textField(name)) unique('name', name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' '));
    else issue('name', 'Enter a customer name without control characters');
    unique('customer_id', id);
    return { id, name, type, creditLimitPaise, balancePaise };
  }

  const sku = fields.sku.toUpperCase();
  if (/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(fields.sku)) unique('sku', sku);
  else issue('sku', 'Use 1–64 letters, digits, dots, underscores or hyphens, starting with a letter or digit');

  if (file === 'stock.csv') {
    const onHand = read('on_hand', whole(fields.on_hand), 'Use a nonnegative whole-unit quantity');
    const held = read('held', whole(fields.held || '0'), 'Use a nonnegative whole-unit quantity');
    if (held > onHand) issue('held', 'Held units cannot exceed physical stock');
    return { sku, onHand, held };
  }

  const id = read('product_id', whole(fields.product_id, 1), 'Use a positive integer product ID');
  const pricePaise = read('price_inr', paise(fields.price_inr), 'Use nonnegative INR with up to two decimal places');
  const reorderLevel = fields.reorder_level
    ? read('reorder_level', whole(fields.reorder_level, 1), 'Use a positive whole-unit quantity or leave blank')
    : config.inventory.defaultReorderLevel;
  const { name, category, unit, hsn } = fields;
  for (const field of ['name', 'category', 'unit']) {
    if (!textField(fields[field])) issue(field, 'Enter a value without control characters');
  }
  if (!/^(?:[0-9]{4}|[0-9]{6}|[0-9]{8})$/.test(hsn)) issue('hsn', 'Use 4, 6 or 8 HSN digits');
  unique('product_id', id);
  return { id, sku, name, category, unit, hsn, pricePaise, reorderLevel };
}

function previewOpening(sources) {
  const errors = [];
  const rows = {};
  const keys = {};
  for (const file of Object.keys(columns)) {
    const parsed = readRows(file, sources[file], errors);
    if (!parsed) continue;
    const seen = Object.fromEntries(['sku', 'product_id', 'customer_id', 'name'].map(field => [field, new Map()]));
    keys[file] = seen.sku;
    rows[file] = parsed.flatMap(({ row, fields }) => {
      const before = errors.length;
      const value = validateRow(file, row, fields, seen, errors);
      return errors.length === before ? [{ row, ...value }] : [];
    });
  }

  const catalogKeys = keys['products.csv'];
  const stockKeys = keys['stock.csv'];
  if (catalogKeys && stockKeys) {
    for (const [sku, row] of catalogKeys) {
      if (!stockKeys.has(sku)) errors.push({ file: 'products.csv', row, field: 'sku', message: 'Missing opening stock row for this SKU' });
    }
    for (const [sku, row] of stockKeys) {
      if (!catalogKeys.has(sku)) errors.push({ file: 'stock.csv', row, field: 'sku', message: 'SKU is missing from products.csv' });
    }
  }
  if (errors.length) return { format, ok: false, errors };

  const stockBySku = new Map(rows['stock.csv'].map(row => [row.sku, row]));
  const products = rows['products.csv'].sort((a, b) => a.id - b.id);
  const customers = rows['khata.csv'].sort((a, b) => a.id - b.id);
  const totals = { products: products.length, stockRows: stockBySku.size, customers: customers.length,
    onHand: 0, held: 0, sellable: 0, duePaise: 0, creditPaise: 0, netPaise: 0 };
  const stockReport = products.map(({ sku, row: productRow, ...product }) => {
    const { row: stockRow, onHand, held } = stockBySku.get(sku);
    totals.onHand += onHand;
    totals.held += held;
    totals.sellable += onHand - held;
    if (!Number.isSafeInteger(totals.onHand)) {
      errors.push({ file: 'stock.csv', row: stockRow, field: 'on_hand', message: 'Combined physical stock exceeds the safe integer range' });
    }
    return { ...product, sku, productRow, stockRow, onHand, held, sellable: onHand - held };
  });
  for (const { row, balancePaise } of customers) {
    totals.duePaise += Math.max(0, balancePaise);
    totals.creditPaise += Math.max(0, -balancePaise);
    if (!Number.isSafeInteger(totals.duePaise) || !Number.isSafeInteger(totals.creditPaise)) {
      errors.push({ file: 'khata.csv', row, field: 'opening_balance_inr', message: 'Combined opening due or credit exceeds the safe integer range' });
    }
  }
  if (errors.length) return { format, ok: false, errors };
  totals.netPaise = totals.duePaise - totals.creditPaise;

  const snapshot = {
    nextOrderId: 1001,
    nextSettlementId: 501,
    products: products.map(({ row, pricePaise, ...product }) => {
      const { onHand, held } = stockBySku.get(product.sku);
      return { ...product, price: pricePaise / 100, stock: onHand, reserved: held };
    }),
    customers: customers.map(({ row, creditLimitPaise, balancePaise, ...customer }) => ({
      ...customer, phone: '', gstin: '', creditLimit: creditLimitPaise / 100,
      openingBalance: balancePaise / 100, totalBilled: 0, totalSettled: 0, balance: balancePaise / 100
    })),
    orders: [],
    settlements: [],
    auditLog: []
  };
  return { format, ok: true, totals, stock: stockReport, khata: customers, snapshot };
}

module.exports = { previewOpening, files: Object.keys(columns) };
