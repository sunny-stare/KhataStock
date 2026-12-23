var express = require('express');
var dates = require('../lib/dates');
var { readRoute, writeRoute, reply } = require('../lib/repository-route');
var { requireRole } = require('../lib/staff-access');
var appendAudit = require('../lib/audit');
var inventory = require('../lib/inventory');
var pricing = require('../lib/pricing');
var coupons = require('../lib/coupons');
var orders = require('../lib/orders');
var ledger = require('../lib/ledger');

var router = express.Router();

router.get('/orders', readRoute(function (req, res, db) {
  var filters = {
    status: req.query.status || 'all',
    search: req.query.search || '',
    from: req.query.from || '',
    to: req.query.to || ''
  };
  if ((filters.from && !dates.normalizeDateKey(filters.from)) ||
      (filters.to && !dates.normalizeDateKey(filters.to)) ||
      (filters.to && dates.normalizeDateKey(filters.from) > dates.normalizeDateKey(filters.to))) {
    return res.status(400).json({ error: 'Invalid date range' });
  }
  res.json(orders.list(db, filters));
}));

router.get('/orders/:id', readRoute(function (req, res, db) {
  var o = orders.get(db, req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  res.json(o);
}));

function requireCheckoutOrigin(req, res, next) {
  const staffId = req.get('X-KhataStock-Staff');
  if (staffId !== undefined && (staffId !== req.staff?.id ||
      req.get('X-KhataStock-Store') !== req.storeId)) {
    return res.status(403).json({ error: 'Sign in to the staff account and store that queued this order' });
  }
  next();
}

router.post('/orders', requireRole('cashier', 'manager'), requireCheckoutOrigin, writeRoute(function (req, db) {
  var body = req.body || {};
  var cart = inventory.resolveItems(db.products, body.items);
  if (cart.error) return reply(400, { error: cart.error });
  var items = cart.items;

  var stock = inventory.check(db.products, items);
  if (!stock.ok) {
    return reply(409, { error: stock.msg });
  }

  var sub = pricing.subtotal(items);
  var rawCoupon = coupons.normalizeCode(body.coupon);
  if (rawCoupon) {
    var checkCoupon = coupons.validate(rawCoupon, sub);
    if (!checkCoupon.valid) {
      return reply(400, { error: checkCoupon.error });
    }
  }

  var totals = pricing.computeTotals(items, rawCoupon);
  if ((body.paymentMode != null && typeof body.paymentMode !== 'string') ||
      (body.customer != null && typeof body.customer !== 'string') ||
      !['completed', 'pending'].includes(body.status || 'completed')) {
    return reply(400, { error: 'Invalid order details' });
  }
  var paymentMode = (body.paymentMode || 'cash').toLowerCase();
  if (!['cash', 'upi', 'khata'].includes(paymentMode)) {
    return reply(400, { error: 'Invalid payment mode' });
  }
  var customerName = (body.customer || '').trim() || 'Walk-in';
  var customerId = body.customerId ? Number(body.customerId) : null;
  if (body.customerId != null && (!/^[1-9]\d*$/.test(String(body.customerId)) ||
      !Number.isSafeInteger(customerId) || !ledger.findCustomer(db, customerId))) {
    return reply(400, { error: 'Invalid customer account' });
  }

  if (customerId) {
    var custObj = ledger.findCustomer(db, customerId);
    if (custObj) {
      customerName = custObj.name;
    }
  }

  if (paymentMode === 'khata') {
    if (!customerId) {
      return reply(400, { error: 'Select a registered Khata customer account for credit billing' });
    }
    var khataRes = ledger.chargeOrderToKhata(db, customerId, totals.total);
    if (!khataRes.ok) {
      return reply(409, { error: khataRes.error });
    }
  }

  inventory.reserve(db.products, items);

  var order = orders.add(db, {
    customer: customerName,
    customerId: customerId,
    paymentMode: paymentMode,
    status: body.status || 'completed',
    items: items,
    coupon: rawCoupon,
    totals: totals
  });

  appendAudit(db, 'ORDER_CREATED', 'Order #' + order.id + ' (' + customerName + ') ₹' + order.total.toFixed(2), req.staff);

  return reply(201, order);
}, { kind: 'checkout', keyed: true }));

router.post('/orders/:id/dispatch', requireRole('cashier', 'manager'), writeRoute(function (req, db) {
  var order = orders.get(db, req.params.id);
  if (!order) return reply(404, { error: 'Order not found' });
  if (order.status !== 'pending') return reply(409, { error: 'Only pending orders can be dispatched' });
  order.status = 'completed';
  appendAudit(db, 'ORDER_DISPATCHED', 'Order #' + order.id + ' dispatched', req.staff);
  return reply(200, order);
}));

router.post('/orders/:id/cancel', requireRole('manager'), writeRoute(function (req, db) {
  var reason = (req.body && req.body.reason) ? req.body.reason : 'Cancelled from order desk';
  var result = orders.cancel(db, req.params.id, reason);

  if (!result.ok) {
    return reply(400, { error: result.error });
  }

  appendAudit(db, 'ORDER_CANCELLED', 'Order #' + result.order.id + ' cancelled', req.staff);

  return reply(200, result.order);
}, { kind: 'cancel' }));

module.exports = router;
