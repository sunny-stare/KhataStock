const config = require('../config');

const money = amount => Number.isSafeInteger(amount) ? '₹' + (amount / 100).toFixed(2) : 'Unavailable';

function escapeText(value) {
  return String(value ?? '').replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]);
}

function renderSpecimen(record) {
  const draft = record.taxReviewDraft;
  const rows = draft.lines.map(line => '<tr><td>' + escapeText(line.name) + '</td><td>' +
    escapeText(line.hsn) + '</td><td>' + escapeText(line.qty) + '</td><td>' +
    (Number.isFinite(line.gstPercent) ? escapeText(line.gstPercent) + '%' : 'Unavailable') + '</td><td>' +
    money(line.taxPaise) + '</td></tr>').join('');
  const payment = record.disposition === 'test_provider_refund'
    ? 'Verified Razorpay Test Mode refund ' + escapeText(record.providerRefundId)
    : record.disposition === 'khata_credit' ? 'Customer Khata credit recorded' : 'Cash refund recorded in the demo';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Credit note specimen ' + Number(record.id) + '</title>' +
    '<style>body{font:1rem/1.5 system-ui,sans-serif;margin:24px auto;padding:0 16px;max-width:680px;color:#142133}' +
    'h1{line-height:1.15}.specimen{padding:12px;background:#eef2f8}table{width:100%;border-collapse:collapse}' +
    'th,td{padding:6px;text-align:left;border-bottom:1px solid #d9dfeb}.table-wrap{overflow-x:auto}' +
    'dl{display:grid;grid-template-columns:auto 1fr;gap:6px 14px}dd{margin:0}button{font:inherit;padding:8px 12px}' +
    '@media print{button{display:none}}</style></head><body>' +
    '<main><h1>Credit note specimen</h1><p class="specimen">Synthetic demo · No GST filing or tax adjustment</p>' +
    '<dl><dt>Specimen reference</dt><dd>DEMO-CN-' + Number(record.id) + '</dd>' +
    '<dt>Return date</dt><dd>' + escapeText(record.date) + '</dd>' +
    '<dt>Demo supplier</dt><dd>' + escapeText(config.shop.name) + ' · ' + escapeText(config.shop.address) + '</dd>' +
    '<dt>Recipient</dt><dd>' + escapeText(draft.customer) + '</dd>' +
    '<dt>Original invoice</dt><dd><a href="/orders/' + Number(record.orderId) + '/invoice">' +
    escapeText(draft.invoiceNumber) + '</a> · ' + escapeText(draft.invoiceDate) + '</dd>' +
    '<dt>Reason</dt><dd>' + escapeText(record.reason) + '</dd>' +
    '<dt>Settlement</dt><dd>' + payment + '</dd></dl>' +
    '<div class="table-wrap"><table><thead><tr><th>Item</th><th>HSN</th><th>Qty</th><th>GST rate</th><th>GST credit</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<dl><dt>Taxable credit</dt><dd>' + money(draft.taxablePaise) + '</dd>' +
    '<dt>GST credit</dt><dd>' + money(draft.taxPaise) + '</dd>' +
    '<dt>Total credit</dt><dd><strong>' + money(record.amountPaise) + '</strong></dd>' +
    '<dt>Line GST evidence</dt><dd>' + escapeText(draft.lineGstProvenance) + '</dd></dl>' +
    '<button type="button" id="print-invoice">Print specimen</button></main>' +
    '<script src="/js/print-invoice.js"></script></body></html>';
}

module.exports = renderSpecimen;
