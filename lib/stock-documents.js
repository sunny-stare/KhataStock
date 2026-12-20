const dates = require('./dates');
const inventory = require('./inventory');
const invoice = require('./invoice');
const ledger = require('./ledger');
const orders = require('./orders');

const integer = value => Number.isSafeInteger(value) && value >= 0;
const paise = value => Math.round(value * 100);
const text = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';

function stockItems(db, lines) {
  return lines.every(({ id, qty }) => {
    const product = inventory.find(db.products, id);
    return product && integer(Number(product.stock)) && integer(Number(product.stock) + qty);
  });
}

function receive(db, body) {
  const supplierCode = text(body.supplierCode, 64).toUpperCase();
  const supplierName = text(body.supplierName, 120);
  const invoiceNumber = text(body.invoiceNumber, 64).toUpperCase();
  const invoiceDate = dates.normalizeDateKey(body.invoiceDate);
  const date = dates.today();
  if (!supplierCode || !supplierName || !invoiceNumber || !invoiceDate ||
      invoiceDate > dates.normalizeDateKey(date) || !Array.isArray(body.lines) ||
      !body.lines.length || body.lines.length > 100) {
    return { status: 400, error: 'Supplier, invoice reference, invoice date and receipt lines are required' };
  }

  const fiscalYear = dates.getFiscalYear(invoiceDate);
  const receipts = db.supplierReceipts ??= [];
  if (receipts.some(row => row.supplierCode === supplierCode &&
      row.invoiceNumber === invoiceNumber && row.fiscalYear === fiscalYear)) {
    return { status: 409, error: 'Supplier invoice already received for this fiscal year' };
  }

  const items = [];
  const seen = new Set();
  let totalPaise = 0;
  for (const line of body.lines) {
    const { productId, quantity, unitCostPaise, taxPaise } = line || {};
    if (!integer(productId) || !productId || seen.has(productId) || !integer(quantity) || !quantity ||
        !integer(unitCostPaise) || !integer(taxPaise)) {
      return { status: 400, error: 'Use one line per product with integer quantities and costs in paise' };
    }
    const product = inventory.find(db.products, productId);
    if (!product) return { status: 404, error: 'Receipt product not found' };
    seen.add(productId);
    totalPaise += quantity * unitCostPaise + taxPaise;
    items.push({ id: product.id, sku: product.sku, qty: quantity, unitCostPaise, taxPaise });
  }
  if (!integer(totalPaise) || !stockItems(db, items)) return { status: 409, error: 'Receipt exceeds stock or amount limits' };

  const receipt = {
    id: receipts.length + 1, date, supplierCode, supplierName, invoiceNumber, invoiceDate,
    fiscalYear, items, totalPaise, currency: 'INR'
  };
  inventory.release(db.products, items);
  receipts.push(receipt);
  return { status: 201, record: receipt };
}

function acceptReturn(db, orderId, body) {
  const reason = text(body.reason, 240);
  if (!reason || typeof body.restock !== 'boolean') {
    return { status: 400, error: 'A return reason and explicit restock choice are required' };
  }
  const order = orders.get(db, orderId);
  if (!order) return { status: 404, error: 'Order not found' };
  const returns = db.saleReturns ??= [];
  if (order.status !== 'completed' || returns.some(row => row.orderId === order.id)) {
    return { status: 409, error: 'Only completed orders without a prior return are eligible' };
  }
  if (!Number.isFinite(order.total) || !integer(paise(order.total)) || !Array.isArray(order.items) || !order.items.length ||
      !order.items.every(item => integer(item.qty) && item.qty > 0)) {
    return { status: 409, error: 'Original order is incomplete' };
  }

  if (!['cash', 'upi', 'khata'].includes(order.paymentMode)) {
    return { status: 409, error: 'Original payment mode is unavailable for returns' };
  }
  if (order.paymentMode === 'upi' && (!order.sandboxRefund ||
      order.sandboxRefund.amountPaise !== paise(order.total))) {
    return { status: 409, error: 'A verified full provider refund is required for this payment' };
  }
  if (order.paymentMode === 'khata') {
    const customer = ledger.findCustomer(db, order.customerId);
    if (!customer || paise(customer.totalBilled) < paise(order.total) || !Number.isFinite(customer.totalBilled)) {
      return { status: 409, error: 'The original Khata debit could not be reconciled' };
    }
  }

  // Combine repeated SKU lines before checking stock limits.
  const demand = new Map();
  for (const { id, qty } of order.items) demand.set(Number(id), (demand.get(Number(id)) ?? 0) + qty);
  const stock = [...demand].map(([id, qty]) => ({ id, qty }));
  if (body.restock && !stockItems(db, stock)) return { status: 409, error: 'Returned stock cannot be restored' };

  const figures = invoice.computeInvoiceFigures(order);
  const taxablePaise = paise(figures.subtotal) - paise(figures.discount);
  const taxPaise = paise(figures.tax);
  const reconciledTax = integer(taxablePaise) && integer(taxPaise) &&
    taxablePaise + taxPaise === paise(order.total);
  const lineGstProvenance = reconciledTax
    ? figures.lineGstSource ?? (order.pricingSnapshot?.version === 1 ? 'snapshot' : 'unavailable')
    : 'unavailable';
  const record = {
    id: returns.length + 1, date: dates.today(), orderId: order.id, reason, restock: body.restock,
    amountPaise: paise(order.total), currency: 'INR',
    disposition: order.paymentMode === 'khata' ? 'khata_credit' :
      order.paymentMode === 'cash' ? 'cash_refund_recorded' : 'test_provider_refund',
    ...(order.sandboxRefund && { providerRefundId: order.sandboxRefund.refundId }),
    taxReviewDraft: {
      documentType: 'return_credit_review',
      status: 'draft',
      invoiceNumber: 'INV-' + order.id,
      invoiceDate: order.date,
      customer: order.customer,
      taxablePaise: reconciledTax ? taxablePaise : null,
      taxPaise: reconciledTax ? taxPaise : null,
      lineGstProvenance,
      lines: figures.rows.map(({ name, sku, hsn, qty, lineTax, gstPercent }) =>
        ({ name, sku, hsn, qty, gstPercent: lineGstProvenance === 'unavailable' ? null : gstPercent, taxPaise: lineGstProvenance === 'unavailable' || !integer(paise(lineTax ?? NaN)) ? null : paise(lineTax) }))
    }
  };
  if (body.restock) inventory.release(db.products, stock);
  if (order.paymentMode === 'khata') ledger.reverseOrderDebit(db, order.customerId, order.total);
  returns.push(record);
  order.returnId = record.id;
  return { status: 201, record };
}

module.exports = { receive, acceptReturn };
