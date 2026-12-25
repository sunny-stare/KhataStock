var express = require('express');
var crypto = require('node:crypto');
var config = require('../config');
var { readRoute } = require('../lib/repository-route');
var { requireRole } = require('../lib/staff-access');
var reports = require('../lib/reports');
var { getDemandForecast } = require('../lib/demand-forecast');
var { getReorderSuggestions } = require('../lib/reorder-suggestions');
var { getKhataAgeing } = require('../lib/khata-ageing');
var { assistantQuestions } = require('../lib/read-only-assistant');
var inventory = require('../lib/inventory');
var pricing = require('../lib/pricing');
var coupons = require('../lib/coupons');

var router = express.Router();

router.get('/reports/dashboard', readRoute(function (req, res, db) {
  res.json({
    shop: config.shop,
    summary: reports.getDashboardSummary(db),
    recentAudit: (db.auditLog || []).slice(0, 12)
  });
}));

router.get('/reports/gst-reconciliation', readRoute(function (req, res, db) {
  res.json(reports.getGstReconciliation(db));
}));

router.get('/reports/demand-forecast', requireRole('cashier', 'manager', 'accountant'), readRoute(function (req, res, db) {
  res.set('Cache-Control', 'no-store');
  res.json({ storeId: req.storeId, ...getDemandForecast(db) });
}));

router.get('/reports/reorder-suggestions', requireRole('cashier', 'manager', 'accountant'), function (req, res, next) {
  const raw = req.query.leadTimeDays;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    return res.status(400).json({ error: 'leadTimeDays must be a nonnegative whole number' });
  }
  res.locals.leadTimeDays = Number(raw);
  next();
}, readRoute(function (req, res, db) {
  res.set('Cache-Control', 'no-store');
  res.json({ storeId: req.storeId, ...getReorderSuggestions(db, res.locals.leadTimeDays) });
}));

router.get('/reports/khata-ageing', requireRole('cashier', 'manager', 'accountant'), readRoute(function (req, res, db) {
  res.set('Cache-Control', 'no-store');
  res.json({ storeId: req.storeId, ...getKhataAgeing(db) });
}));

router.get('/assistant', requireRole('cashier', 'manager', 'accountant'), function (req, res, next) {
  res.set('Cache-Control', 'no-store');
  const question = assistantQuestions.get(req.query.question);
  if (!question) return res.status(400).json({ error: 'Unsupported assistant question' });
  const rawId = req.query[question.idParameter];
  if (Object.keys(req.query).length !== 2 || typeof rawId !== 'string' ||
      !/^\d+$/.test(rawId) || !Number.isSafeInteger(Number(rawId)) || Number(rawId) < 1) {
    return res.status(400).json({ error: `Supply only question and a positive whole ${question.idParameter}` });
  }
  res.locals.assistantRequest = { question, id: Number(rawId) };
  next();
}, readRoute(function (req, res, db) {
  const { question, id } = res.locals.assistantRequest;
  const result = question.answer(db, id);
  if (!result) return res.status(404).json({ error: 'Record not found in the selected store' });
  res.json({
    storeId: req.storeId,
    question: req.query.question,
    ...result,
    citations: result.citations.map(citation => ({ ...citation, storeId: req.storeId }))
  });
}));

// Cart live preview calculation for the POS drawer
router.post('/pricing/preview', readRoute(function (req, res, db) {
  var body = req.body || {};
  var cart = inventory.resolveItems(db.products, body.items);
  if (cart.error) return res.status(400).json({ error: cart.error });
  var resolved = cart.items;

  var sub = pricing.subtotal(resolved);
  var code = coupons.normalizeCode(body.coupon);
  var couponStatus = coupons.validate(code, sub);
  var totals = pricing.computeTotals(resolved, couponStatus.valid ? code : '');

  res.json({
    totals: totals,
    couponStatus: couponStatus
  });
}));

router.get('/admin/export', function (req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (req.app.locals.staffAccounts || req.app.locals.staffRole) return next();
  var token = process.env.KHATASTOCK_EXPORT_TOKEN;
  if (!token || !token.trim()) return res.sendStatus(403);
  var expected = Buffer.from('Bearer ' + token);
  var supplied = Buffer.from(req.get('Authorization') || '');
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return res.sendStatus(403);
  }
  next();
}, requireRole('accountant'), readRoute(function (req, res, db) {
  res.json(db);
}));

module.exports = router;
