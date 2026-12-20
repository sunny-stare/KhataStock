const express = require('express');
const appendAudit = require('../lib/audit');
const { readRoute, writeRoute, reply } = require('../lib/repository-route');
const { requireRole } = require('../lib/staff-access');
const { receive, acceptReturn } = require('../lib/stock-documents');

const router = express.Router();
const manager = requireRole('manager');
const reviewer = requireRole('manager', 'accountant');

router.get('/supplier-receipts', reviewer, readRoute((req, res, db) => {
  res.json(db.supplierReceipts ?? []);
}));
router.get('/sale-returns', reviewer, readRoute((req, res, db) => {
  res.json(db.saleReturns ?? []);
}));

router.get('/sale-returns/:id', reviewer, readRoute((req, res, db) => {
  const record = db.saleReturns?.find(entry => String(entry.id) === req.params.id);
  if (!record) return res.status(404).json({ error: 'Return not found' });
  res.json(record);
}));

router.post('/supplier-receipts', manager, writeRoute((req, db) => {
  const result = receive(db, req.body ?? {});
  if (!result.record) return reply(result.status, { error: result.error });
  appendAudit(db, 'SUPPLIER_RECEIPT', 'Supplier receipt #' + result.record.id, req.staff);
  return reply(result.status, result.record);
}, { kind: 'supplier_receipt', keyed: true }));

router.post('/orders/:id/return', manager, writeRoute((req, db) => {
  const result = acceptReturn(db, req.params.id, req.body ?? {});
  if (!result.record) return reply(result.status, { error: result.error });
  appendAudit(db, 'SALE_RETURN', 'Order #' + result.record.orderId + ' returned', req.staff);
  return reply(result.status, result.record);
}, { kind: 'sale_return', keyed: true }));

module.exports = router;
