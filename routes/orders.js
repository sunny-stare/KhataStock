var express = require('express');
var dates = require('../lib/dates');
var store = require('../lib/store');
var inventory = require('../lib/inventory');
var pricing = require('../lib/pricing');
var coupons = require('../lib/coupons');
var orders = require('../lib/orders');
var ledger = require('../lib/ledger');

var router = express.Router();

router.get('/orders', function (req, res) {
  var db = store.read();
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
});

router.get('/orders/:id', function (req, res) {
  var db = store.read();
  var o = orders.get(db, req.params.id);
  if (!o) return res.status(404).json({ error: 'Order not found' });
  res.json(o);
});

router.post('/orders', function (req, res) {
  var db = store.read();
  var body = req.body || {};
  var cart = inventory.resolveItems(db.products, body.items);
  if (cart.error) return res.status(400).json({ error: cart.error });
  var items = cart.items;

  var stock = inventory.check(db.products, items);
  if (!stock.ok) {
    return res.status(409).json({ error: stock.msg });
  }

  var sub = pricing.subtotal(items);
  var rawCoupon = coupons.normalizeCode(body.coupon);
  if (rawCoupon) {
    var checkCoupon = coupons.validate(rawCoupon, sub);
    if (!checkCoupon.valid) {
      return res.status(400).json({ error: checkCoupon.error });
    }
  }

  var totals = pricing.computeTotals(items, rawCoupon);
  if ((body.paymentMode != null && typeof body.paymentMode !== 'string') ||
      (body.customer != null && typeof body.customer !== 'string') ||
      !['completed', 'pending'].includes(body.status || 'completed')) {
    return res.status(400).json({ error: 'Invalid order details' });
  }
  var paymentMode = (body.paymentMode || 'cash').toLowerCase();
  if (!['cash', 'upi', 'khata'].includes(paymentMode)) {
    return res.status(400).json({ error: 'Invalid payment mode' });
  }
  var customerName = (body.customer || '').trim() || 'Walk-in';
  var customerId = body.customerId ? Number(body.customerId) : null;
  if (body.customerId != null && (!/^[1-9]\d*$/.test(String(body.customerId)) ||
      !Number.isSafeInteger(customerId) || !ledger.findCustomer(db, customerId))) {
    return res.status(400).json({ error: 'Invalid customer account' });
  }

  if (customerId) {
    var custObj = ledger.findCustomer(db, customerId);
    if (custObj) {
      customerName = custObj.name;
    }
  }

  if (paymentMode === 'khata') {
    if (!customerId) {
      return res.status(400).json({ error: 'Select a registered Khata customer account for credit billing' });
    }
    var khataRes = ledger.chargeOrderToKhata(db, customerId, totals.total);
    if (!khataRes.ok) {
      return res.status(409).json({ error: khataRes.error });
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

  store.appendAudit(db, 'ORDER_CREATED', 'Order #' + order.id + ' (' + customerName + ') ₹' + order.total.toFixed(2));
  store.write(db);

  res.status(201).json(order);
});

router.post('/orders/:id/dispatch', function (req, res) {
  var db = store.read();
  var order = orders.get(db, req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.status !== 'pending') return res.status(409).json({ error: 'Only pending orders can be dispatched' });
  order.status = 'completed';
  store.appendAudit(db, 'ORDER_DISPATCHED', 'Order #' + order.id + ' dispatched');
  store.write(db);
  res.json(order);
});

router.post('/orders/:id/cancel', function (req, res) {
  var db = store.read();
  var reason = (req.body && req.body.reason) ? req.body.reason : 'Cancelled from order desk';
  var result = orders.cancel(db, req.params.id, reason);

  if (!result.ok) {
    return res.status(400).json({ error: result.error });
  }

  store.appendAudit(db, 'ORDER_CANCELLED', 'Order #' + result.order.id + ' cancelled');
  store.write(db);

  res.json(result.order);
});

module.exports = router;
