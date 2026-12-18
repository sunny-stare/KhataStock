var express = require('express');
var { readRoute, writeRoute, reply } = require('../lib/repository-route');
var { requireRole } = require('../lib/staff-access');
var appendAudit = require('../lib/audit');
var ledger = require('../lib/ledger');

var router = express.Router();

router.get('/customers', readRoute(function (req, res, db) {
  res.json({
    customers: ledger.listCustomers(db),
    settlements: (db.settlements || []).slice(0, 25)
  });
}));

router.post('/customers/:id/settle', requireRole('cashier', 'manager'), writeRoute(function (req, db) {
  var body = req.body || {};

  if (!['cash', 'upi', 'neft'].includes(body.mode ?? 'upi') ||
      (body.note != null && typeof body.note !== 'string')) {
    return reply(400, { error: 'Invalid settlement details' });
  }
  var result = ledger.recordSettlement(
    db,
    req.params.id,
    body.amount,
    body.mode || 'upi',
    body.note || ''
  );

  if (!result.ok) {
    return reply(400, { error: result.error });
  }

  appendAudit(
    db,
    'KHATA_SETTLEMENT',
    result.customer.name + ' settled ₹' + body.amount + ' via ' + (body.mode || 'upi').toUpperCase(),
    req.staff
  );

  return reply(201, result);
}, { kind: 'settlement', keyed: true }));

module.exports = router;
