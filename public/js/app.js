var allProducts = [];
var cartQuantities = {}; // productId -> qty
var activeCategory = 'all';
var customersList = [];
var signedInStaff = null;
var sessionLoaded = false;
var checkoutSending = false;
var catalogLoaded = false;
var customersLoaded = false;

function escapeHtml(value) {
  var entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, function (character) { return entities[character]; });
}

function registerOrigin() {
  return signedInStaff && { staffId: signedInStaff.id, storeId: signedInStaff.storeIds?.[0] ?? 'default' };
}

function setRegisterHeaders(request, origin) {
  if (!origin) return;
  request.setRequestHeader('X-KhataStock-Staff', origin.staffId);
  request.setRequestHeader('X-KhataStock-Store', origin.storeId);
}

function registerDocumentUrl(url) {
  var origin = registerOrigin();
  if (!origin) return url;
  return url + '?' + new URLSearchParams({ registerStaff: origin.staffId, registerStore: origin.storeId });
}

function get(url, cb) {
  var x = new XMLHttpRequest();
  x.open('GET', url);
  setRegisterHeaders(x, registerOrigin());
  x.onload = function () {
    if (x.status === 401) return window.location.reload();
    try {
      var response = JSON.parse(x.responseText);
      if (x.status === 403 && response?.code === 'REGISTER_CONTEXT_MISMATCH') {
        document.getElementById('shop-subtitle').textContent = response.error;
        return;
      }
      cb(response, x.status);
    } catch (e) {
      cb(null, x.status);
    }
  };
  x.send();
}

function post(url, data, cb, key, origin) {
  var x = new XMLHttpRequest();
  x.open('POST', url);
  x.onerror = function () {
    cb(0, { error: 'Connection lost. Check the register before retrying.' });
  };
  x.ontimeout = x.onerror;
  x.setRequestHeader('Content-Type', 'application/json');
  x.setRequestHeader('X-KhataStock-Request', '1');
  setRegisterHeaders(x, origin ?? registerOrigin());
  if (key) {
    x.setRequestHeader('Idempotency-Key', key);
    x.timeout = 15000;
  }
  x.onload = function () {
    var parsed = {};
    try {
      parsed = JSON.parse(x.responseText);
    } catch (e) {
      parsed = { error: x.responseText || 'Request failed' };
    }
    cb(x.status, parsed);
  };
  x.send(JSON.stringify(data));
}

function legacyOperationSlot(kind) {
  return 'khatastock.pending.' + (signedInStaff ? signedInStaff.id + ':' : '') + kind;
}

function operationSlot(kind) {
  var origin = registerOrigin();
  return legacyOperationSlot(kind) + (origin ? ':' + origin.storeId : '');
}

function pendingOperation(kind) {
  return JSON.parse(sessionStorage.getItem(operationSlot(kind)) || 'null');
}

function postOperation(kind, url, data, cb) {
  var origin = registerOrigin();
  var slot = operationSlot(kind);
  var legacySlot = legacyOperationSlot(kind);
  if (origin && sessionStorage.getItem(legacySlot) !== null) {
    if (!window.confirm('An earlier ' + kind + ' retry has no store recorded. Verify its result in the original ' +
        'store first. Clear that retry and continue with the current submission?')) {
      cb(0, { error: 'Reconcile the earlier ' + kind + ' before continuing.' });
      return;
    }
    sessionStorage.removeItem(legacySlot);
  }
  var request = JSON.stringify([url, data]);
  var pending = pendingOperation(kind);
  if (pending && pending.request !== request) {
    if (!window.confirm('Retry the unconfirmed ' + kind + ' with its original details?')) {
      cb(0, { error: 'Confirm the earlier ' + kind + ' before submitting another.' });
      return;
    }
    [url, data] = JSON.parse(pending.request);
  }
  if (!pending) {
    pending = { request: request, key: crypto.randomUUID() };
    sessionStorage.setItem(slot, JSON.stringify(pending));
  }
  post(url, data, function (status, result) {
    if (status === 401) return window.location.reload();
    if (status > 0 && status < 500 && status !== 403) sessionStorage.removeItem(slot);
    if (status === 0 || status >= 500) {
      result = { error: 'The result is unconfirmed. Retry to use the original submission.' };
    }
    cb(status, result);
  }, pending.key, origin);
}

function checkoutSlot() {
  return operationSlot('checkout');
}

function queuedCheckout() {
  if (!signedInStaff) return null;
  return JSON.parse(sessionStorage.getItem(checkoutSlot()) || 'null');
}

function restoreLegacyCheckout() {
  // Older registers saved checkout retries under the staff ID in the default store.
  if (!signedInStaff || (signedInStaff.storeIds?.[0] ?? 'default') !== 'default' || queuedCheckout()) return;
  var legacySlot = legacyOperationSlot('checkout');
  var legacy = JSON.parse(sessionStorage.getItem(legacySlot) || 'null');
  if (!legacy) return;
  var [, payload] = JSON.parse(legacy.request);
  sessionStorage.setItem(checkoutSlot(), JSON.stringify({
    payload: payload, key: legacy.key, staffId: signedInStaff.id, storeId: 'default'
  }));
  sessionStorage.removeItem(legacySlot);
}

function lockCheckoutCart(locked) {
  document.querySelectorAll('#products .qty-stepper button, #products .qty-stepper input, ' +
    '#clear-cart, #customer-select, #customer, #payment-mode, #order-status, #coupon, #promo-chips button')
    .forEach(function (control) { control.disabled = locked; });
}

function checkoutStatus(text, status) {
  var msg = document.getElementById('msg');
  msg.className = status || '';
  msg.textContent = text;
}

function showQueuedCheckout(entry, status) {
  lockCheckoutCart(true);
  var place = document.getElementById('place');
  place.disabled = checkoutSending || Boolean(entry.rejection && !(catalogLoaded && customersLoaded));
  place.textContent = entry.rejection ? 'Review rejected order' : 'Sync queued order';
  document.getElementById('checkout-draft').hidden = true;
  document.getElementById('queued-order').hidden = false;
  document.getElementById('queued-order-items').textContent = entry.payload.items.map(function (item) {
    return item.name + ' × ' + item.qty;
  }).join(', ');
  if (entry.rejection) return checkoutStatus('Checkout rejected. ' + entry.rejection, 'err');
  checkoutStatus(status || 'Order queued in this tab. Stock and billing are confirmed after sync.');
}

function enableCheckoutReview() {
  if (catalogLoaded && customersLoaded && queuedCheckout()?.rejection) {
    document.getElementById('place').disabled = false;
  }
}

function clearQueuedCheckout() {
  sessionStorage.removeItem(checkoutSlot());
  lockCheckoutCart(false);
  document.getElementById('checkout-draft').hidden = false;
  document.getElementById('queued-order').hidden = true;
  document.getElementById('place').textContent = 'Place Order & Commit Stock';
}

function syncCheckout(entry, focusInvoice) {
  if (!entry || entry.rejection || checkoutSending) return;
  if (!navigator.onLine) return showQueuedCheckout(entry);
  checkoutSending = true;
  showQueuedCheckout(entry, 'Syncing queued order…');
  post('/api/orders', entry.payload, function (status, result) {
    checkoutSending = false;
    var place = document.getElementById('place');
    place.disabled = false;
    if (status === 401) return window.location.reload();
    if (status === 201 && Number.isSafeInteger(result?.id) && result.id > 0) {
      clearQueuedCheckout();
      return checkoutResult(status, result, focusInvoice);
    }
    if (status === 403) {
      return showQueuedCheckout(entry, 'Order still queued. Sign in to its original staff account and store to sync it.');
    }
    if ([400, 409, 422].includes(status)) {
      entry.rejection = result?.error || 'Review the cart and try again.';
      sessionStorage.setItem(checkoutSlot(), JSON.stringify(entry));
      catalogLoaded = false;
      customersLoaded = false;
      showQueuedCheckout(entry);
      loadProducts();
      loadCustomersDropdown();
      return;
    }
    showQueuedCheckout(entry, 'Order still queued. Sync will retry on reconnect, or you can retry from this tab.');
  }, entry.key, entry);
}

function reviewCheckout(entry) {
  clearQueuedCheckout();
  cartQuantities = Object.fromEntries(entry.payload.items.map(function (item) { return [item.id, item.qty]; }));
  document.getElementById('customer-select').value = entry.payload.customerId ?? '';
  document.getElementById('customer-select').onchange();
  document.getElementById('customer').value = entry.payload.customer;
  document.getElementById('payment-mode').value = entry.payload.paymentMode;
  document.getElementById('order-status').value = entry.payload.status;
  document.getElementById('coupon').value = entry.payload.coupon;
  renderCatalogTable();
  updateCartPreview();
}

function fmtMoney(n) {
  var val = Number(n || 0);
  return '₹' + val.toFixed(2);
}

function loadDashboardSummary() {
  get('/api/reports/dashboard', function (data) {
    if (!data || !data.summary) return;
    var s = data.summary;
    document.getElementById('shop-subtitle').textContent = data.shop.name + ' · ' + data.shop.tagline;
    document.getElementById('shop-gstin').textContent = 'GSTIN: ' + data.shop.gstin;

    document.getElementById('kpi-revenue').textContent = fmtMoney(s.grossRevenue);
    document.getElementById('kpi-tax').textContent =
      'GST Collected: ' + fmtMoney(s.totalTaxCollected) + ' · Discounts: ' + fmtMoney(s.totalDiscountGiven) + ' · Returns: ' + fmtMoney(s.returnedValuePaise / 100);

    document.getElementById('kpi-orders').textContent = s.totalOrders + ' Orders';
    document.getElementById('kpi-orders-sub').textContent =
      s.activeOrdersCount + ' billed · ' + s.pendingCount + ' pending · ' + s.cancelledCount +
      ' cancelled · ' + s.returnedCount + ' returned';

    document.getElementById('kpi-khata').textContent = fmtMoney(s.totalKhataReceivable);

    var inv = s.inventory || {};
    document.getElementById('kpi-stock').textContent = (inv.totalSkus || 0) + ' SKUs';
    document.getElementById('kpi-stock-sub').textContent =
      (inv.outOfStockCount || 0) + ' out of stock · ' + (inv.lowStockCount || 0) + ' low stock';

    document.getElementById('badge-orders').textContent = s.totalOrders;

    var alertBtn = document.getElementById('recon-alert-btn');
    var alertText = document.getElementById('recon-alert-text');
    var badgeAudit = document.getElementById('badge-audit');

    if (s.reconciliationMismatchCount > 0) {
      alertBtn.className = 'alert-chip';
      alertText.textContent = s.reconciliationMismatchCount + ' Invoice GST Mismatches (Δ ' + fmtMoney(s.reconciliationTotalDelta) + ')';
      badgeAudit.className = 'tab-badge warn';
      badgeAudit.textContent = s.reconciliationMismatchCount;
    } else {
      alertBtn.className = 'alert-chip ok';
      alertText.textContent = 'Invoices & Ledger Balanced';
      badgeAudit.className = 'tab-badge ok';
      badgeAudit.textContent = 'OK';
    }
  });
}

function renderCatalogTable() {
  var search = (document.getElementById('pos-search').value || '').toLowerCase().trim();
  var html = '';

  for (var i = 0; i < allProducts.length; i++) {
    var p = allProducts[i];
    if (activeCategory !== 'all' && p.category !== activeCategory) continue;
    if (search) {
      var match = p.name.toLowerCase().indexOf(search) !== -1 ||
        p.sku.toLowerCase().indexOf(search) !== -1 ||
        String(p.hsn).indexOf(search) !== -1;
      if (!match) continue;
    }

    var sellable = p.sellable != null ? p.sellable : p.stock;
    var stockBadge = '';
    if (sellable <= 0) {
      stockBadge = '<span class="stock-pill out">Out of Stock (0)</span>';
    } else if (sellable <= 2) {
      stockBadge = '<span class="stock-pill low">' + escapeHtml(sellable) + ' Left (Low)</span>';
    } else {
      stockBadge = '<span class="stock-pill in">' + escapeHtml(sellable) + ' Available</span>';
    }

    var reservedNote = p.reserved ? '<div class="prod-cat">Physical: ' + escapeHtml(p.stock) + ' · Reserved: ' + escapeHtml(p.reserved) + '</div>' : '';
    var curQty = cartQuantities[p.id] || 0;

    html += '<tr>' +
      '<td><div><span class="sku-code">' + escapeHtml(p.sku) + '</span><span class="prod-name">' + escapeHtml(p.name) + '</span></div>' +
      '<div class="prod-cat">' + escapeHtml(p.category) + ' · per ' + escapeHtml(p.unit || 'unit') + '</div></td>' +
      '<td><span class="hsn-badge">HSN ' + escapeHtml(p.hsn) + '</span><span class="gst-badge">' + escapeHtml(p.gstPercent) + '% GST</span></td>' +
      '<td class="r"><strong>' + fmtMoney(p.price) + '</strong></td>' +
      '<td class="r">' + stockBadge + reservedNote + '</td>' +
      '<td class="c">' +
      '<div class="qty-stepper">' +
      '<button type="button" class="qty-btn" aria-label="Decrease quantity for ' + escapeHtml(p.name) + '" data-step="-1" data-id="' + Number(p.id) + '">-</button>' +
      '<input type="number" aria-label="Quantity for ' + escapeHtml(p.name) + '" min="0" value="' + escapeHtml(curQty) + '" id="qty-' + Number(p.id) + '" data-qty-id="' + Number(p.id) + '">' +
      '<button type="button" class="qty-btn" aria-label="Increase quantity for ' + escapeHtml(p.name) + '" data-step="1" data-id="' + Number(p.id) + '">+</button>' +
      '</div>' +
      '</td>' +
      '</tr>';
  }

  if (!html) {
    html = '<tr><td colspan="5" class="c" style="padding:24px;color:#64748b">No products match the current filter.</td></tr>';
  }

  document.querySelector('#products tbody').innerHTML = html;
  if (queuedCheckout()) lockCheckoutCart(true);
}

window.stepQty = function (productId, delta) {
  var current = parseInt(cartQuantities[productId] || 0, 10);
  var next = Math.max(0, current + delta);
  cartQuantities[productId] = next;
  var input = document.getElementById('qty-' + productId);
  if (input) input.value = next;
  updateCartPreview();
};

window.onQtyInput = function (productId, rawVal) {
  var val = parseInt(rawVal, 10);
  if (isNaN(val) || val < 0) val = 0;
  cartQuantities[productId] = val;
  updateCartPreview();
};

function getSelectedCartItems() {
  var items = [];
  for (var i = 0; i < allProducts.length; i++) {
    var p = allProducts[i];
    var q = parseInt(cartQuantities[p.id] || 0, 10);
    if (q > 0) {
      items.push({
        id: p.id,
        name: p.name,
        price: p.price,
        qty: q
      });
    }
  }
  return items;
}

var previewVersion = 0;
function updateCartPreview() {
  var version = ++previewVersion;
  var items = getSelectedCartItems();
  var countEl = document.getElementById('cart-count');
  var listEl = document.getElementById('cart-items-list');
  var feedbackEl = document.getElementById('coupon-feedback');
  var couponCode = document.getElementById('coupon').value;

  var totalUnits = 0;
  for (var i = 0; i < items.length; i++) {
    totalUnits += items[i].qty;
  }
  countEl.textContent = items.length + ' SKUs, ' + totalUnits + ' units';

  if (!items.length) {
    listEl.className = 'cart-items-empty';
    listEl.innerHTML = 'No items selected yet. Adjust quantities in the catalog table.';
    document.getElementById('preview-subtotal').textContent = '₹0.00';
    document.getElementById('preview-discount').textContent = '-₹0.00';
    document.getElementById('preview-tax').textContent = '₹0.00';
    document.getElementById('preview-total').textContent = '₹0.00';
    feedbackEl.textContent = '';
    return;
  }

  var miniHtml = '';
  for (var j = 0; j < items.length; j++) {
    var it = items[j];
    miniHtml += '<div class="cart-mini-item">' +
      '<span>' + escapeHtml(it.name) + ' &times; ' + escapeHtml(it.qty) + '</span>' +
      '<strong>' + fmtMoney(it.price * it.qty) + '</strong>' +
      '</div>';
  }
  listEl.className = '';
  listEl.innerHTML = miniHtml;
  document.getElementById('preview-subtotal').textContent = '—';
  document.getElementById('preview-discount').textContent = '—';
  document.getElementById('preview-tax').textContent = '—';
  document.getElementById('preview-total').textContent = '—';
  feedbackEl.textContent = '';

  post('/api/pricing/preview', { items: items, coupon: couponCode }, function (status, res) {
    if (version !== previewVersion || !res || !res.totals) return;
    var t = res.totals;
    document.getElementById('preview-subtotal').textContent = fmtMoney(t.subtotal);
    document.getElementById('preview-discount').textContent = '-' + fmtMoney(t.discount);
    document.getElementById('preview-tax').textContent = fmtMoney(t.tax);
    document.getElementById('preview-total').textContent = fmtMoney(t.total);

    if (couponCode && res.couponStatus) {
      if (res.couponStatus.valid) {
        feedbackEl.className = 'field-hint ok';
        feedbackEl.textContent = 'Promo applied: saved ' + fmtMoney(t.discount);
      } else {
        feedbackEl.className = 'field-hint err';
        feedbackEl.textContent = res.couponStatus.error;
      }
    } else {
      feedbackEl.textContent = '';
    }
  });
}

function loadProducts() {
  get('/api/products', function (data) {
    if (!data) return;
    allProducts = data;
    catalogLoaded = true;
    renderCatalogTable();
    renderInventoryAuditTable();
    enableCheckoutReview();
  });
}

function loadCustomersDropdown() {
  get('/api/customers', function (data) {
    if (!data || !data.customers) return;
    customersList = data.customers;
    customersLoaded = true;

    var posSelect = document.getElementById('customer-select');
    var settleSelect = document.getElementById('settle-customer');

    var posOpts = '<option value="">-- Walk-in / Custom Name --</option>';
    var settleOpts = '';

    for (var i = 0; i < customersList.length; i++) {
      var c = customersList[i];
      posOpts += '<option value="' + Number(c.id) + '">' + escapeHtml(c.name) + ' (' + escapeHtml(c.type) + ' · Due: ' + fmtMoney(c.balance) + ')</option>';
      settleOpts += '<option value="' + Number(c.id) + '">' + escapeHtml(c.name) + ' (Due: ' + fmtMoney(c.balance) + ')</option>';
    }

    posSelect.innerHTML = posOpts;
    enableCheckoutReview();
    settleSelect.innerHTML = settleOpts;

    renderKhataTable(data.customers, data.settlements || []);
  });
}

function loadOrders() {
  var search = document.getElementById('orders-search').value || '';
  var status = document.getElementById('orders-status').value || 'all';
  var from = document.getElementById('orders-from').value || '';
  var to = document.getElementById('orders-to').value || '';

  var qs = '?status=' + encodeURIComponent(status) +
    '&search=' + encodeURIComponent(search) +
    '&from=' + encodeURIComponent(from) +
    '&to=' + encodeURIComponent(to);

  get('/api/orders' + qs, function (data) {
    if (!data) return;
    var canManageOrders = !signedInStaff || signedInStaff.role === 'manager';
    var html = '';
    for (var i = 0; i < data.length; i++) {
      var o = data[i];
      var itemSummary = (o.items || []).map(function (it) {
        return it.name + ' (' + escapeHtml(it.qty) + ')';
      }).join(', ');

      var st = ['pending', 'cancelled'].includes(o.status) ? o.status : 'completed';
      var cancelBtn = st !== 'cancelled' && !o.returnId && !o.sandboxPayment && canManageOrders
        ? ' <button type="button" class="btn btn-danger-outline" data-cancel-id="' + Number(o.id) + '">Cancel</button>'
        : '';

      html += '<tr>' +
        '<td><strong>#' + Number(o.id) + '</strong></td>' +
        '<td>' + escapeHtml(o.date) + '</td>' +
        '<td><strong>' + escapeHtml((o.customer || 'Walk-in')) + '</strong></td>' +
        '<td style="max-width:260px;font-size:12px;color:#475569">' + escapeHtml(itemSummary) + '</td>' +
        '<td><span class="sku-code">' + escapeHtml((o.paymentMode || 'cash').toUpperCase()) + '</span></td>' +
        '<td>' + (o.coupon ? '<span class="gst-badge">' + escapeHtml(o.coupon) + '</span>' : '<span style="color:#94a3b8">-</span>') + '</td>' +
        '<td class="r">' + fmtMoney(o.subtotal) + '</td>' +
        '<td class="r" style="color:#15803d">' + (o.discount ? '-' + fmtMoney(o.discount) : '₹0.00') + '</td>' +
        '<td class="r">' + fmtMoney(o.tax) + '</td>' +
        '<td class="r"><strong>' + fmtMoney(o.total) + '</strong></td>' +
        '<td><span class="status-pill ' + st + '">' + (o.returnId ? 'returned' : st) + '</span></td>' +
        '<td class="r" style="white-space:nowrap">' +
        '<a class="btn-link" href="' + escapeHtml(registerDocumentUrl('/orders/' + Number(o.id) + '/invoice')) + '" target="_blank">Invoice &nearr;</a>' +
        (st === 'pending' && signedInStaff?.role !== 'accountant' ? ' <button type="button" class="btn" data-dispatch-id="' + Number(o.id) + '">Dispatch</button>' : '') +
        (st === 'completed' && !o.returnId && canManageOrders &&
          (o.paymentMode !== 'upi' || o.sandboxRefund) ?
          ' <button type="button" class="btn" data-return-id="' + Number(o.id) + '">Return</button>' : '') +
        (o.returnId && (canManageOrders || signedInStaff?.role === 'accountant') ?
          ' <button type="button" class="btn" data-review-id="' + Number(o.returnId) + '">Return review</button>' : '') +
        cancelBtn +
        '</td>' +
        '</tr>';
    }

    if (!html) {
      html = '<tr><td colspan="12" class="c" style="padding:24px;color:#64748b">No orders match the selected criteria.</td></tr>';
    }

    document.querySelector('#orders tbody').innerHTML = html;
  });
}

window.dispatchOrder = function (orderId) {
  post('/api/orders/' + orderId + '/dispatch', {}, function (status, result) {
    document.getElementById('orders-action-msg').textContent = status === 200
      ? 'Order #' + orderId + ' dispatched.' : (result && result.error) || 'Dispatch failed';
    loadOrders();
    loadDashboardSummary();
  });
};

window.cancelOrder = function (orderId) {
  var msgEl = document.getElementById('orders-action-msg');
  post('/api/orders/' + orderId + '/cancel', { reason: 'Cancelled from Order Register' }, function (status, res) {
    if (status === 200) {
      msgEl.className = 'ok';
      msgEl.textContent = 'Order #' + orderId + ' has been marked as cancelled and inventory release was triggered.';
      loadOrders();
      loadProducts();
      loadCustomersDropdown();
      loadDashboardSummary();
    } else {
      msgEl.className = 'err';
      msgEl.textContent = (res && res.error) ? res.error : 'Failed to cancel order';
    }
  });
};

function renderKhataTable(customers, settlements) {
  var html = '';
  for (var i = 0; i < customers.length; i++) {
    var c = customers[i];
    var balColor = c.balance > 0 ? '#b91c1c' : '#15803d';
    html += '<tr>' +
      '<td><strong>' + escapeHtml(c.name) + '</strong><div class="prod-cat">' + escapeHtml(c.phone) + '</div></td>' +
      '<td><span class="sku-code">' + escapeHtml(c.type) + '</span>' +
      (c.gstin ? '<div class="prod-cat">' + escapeHtml(c.gstin) + '</div>' : '') + '</td>' +
      '<td class="r">' + fmtMoney(c.creditLimit) + '</td>' +
      '<td class="r">' + fmtMoney(c.openingBalance) + '</td>' +
      '<td class="r">' + fmtMoney(c.totalBilled) + '</td>' +
      '<td class="r">' + escapeHtml(String(c.totalSettled)) + '</td>' +
      '<td class="r"><strong style="color:' + balColor + '">' + fmtMoney(c.balance) + '</strong></td>' +
      '<td class="r">' + (signedInStaff?.role === 'accountant' ? '' : '<button type="button" class="btn btn-ghost btn-sm" data-settle-id="' + Number(c.id) + '">Settle</button>') + '</td>' +
      '</tr>';
  }
  document.querySelector('#customers-table tbody').innerHTML = html;

  var feedHtml = '';
  for (var j = 0; j < settlements.length; j++) {
    var s = settlements[j];
    feedHtml += '<div class="settlement-card">' +
      '<div class="settlement-card-top"><span>' + escapeHtml(s.customerName) + '</span><span style="color:#15803d">+' + fmtMoney(s.amount) + '</span></div>' +
      '<div class="settlement-card-sub">' + escapeHtml(s.date) + ' · ' + escapeHtml(String(s.mode).toUpperCase()) + ' · ' + escapeHtml((s.note || '')) + '</div>' +
      '</div>';
  }
  document.getElementById('settlements-list').innerHTML = feedHtml || '<div class="prod-cat">No settlements logged yet.</div>';
}

window.prefillSettlement = function (customerId) {
  document.getElementById('settle-customer').value = String(customerId);
  document.getElementById('settle-amount').focus();
};

function renderInventoryAuditTable() {
  var html = '';
  for (var i = 0; i < allProducts.length; i++) {
    var p = allProducts[i];
    var sellable = p.sellable != null ? p.sellable : p.stock;
    var health = '<span class="stock-pill in">Healthy</span>';
    if (sellable === 0) {
      health = '<span class="stock-pill out">Depleted</span>';
    } else if (sellable <= 2) {
      health = '<span class="stock-pill low">Critical (1-2 Left)</span>';
    } else if (sellable <= p.reorderLevel) {
      health = '<span class="stock-pill low">Below Reorder (' + escapeHtml(p.reorderLevel) + ')</span>';
    }

    html += '<tr>' +
      '<td><span class="sku-code">' + escapeHtml(p.sku) + '</span></td>' +
      '<td><strong>' + escapeHtml(p.name) + '</strong></td>' +
      '<td>' + escapeHtml(p.category) + '</td>' +
      '<td><span class="hsn-badge">' + escapeHtml(p.hsn) + '</span></td>' +
      '<td class="r">' + escapeHtml(p.gstPercent) + '%</td>' +
      '<td class="r">' + fmtMoney(p.price) + '</td>' +
      '<td class="r">' + escapeHtml(p.stock) + '</td>' +
      '<td class="r">' + escapeHtml((p.reserved || 0)) + '</td>' +
      '<td class="r"><strong>' + escapeHtml(sellable) + '</strong></td>' +
      '<td>' + health + '</td>' +
      '</tr>';
  }
  document.querySelector('#inventory-audit-table tbody').innerHTML = html;
}

function loadGstReconciliation() {
  get('/api/reports/gst-reconciliation', function (data) {
    if (!data || !data.rows) return;
    var pill = document.getElementById('recon-summary-pill');
    if (data.mismatchCount > 0) {
      pill.className = 'status-pill cancelled';
      pill.textContent = data.mismatchCount + ' of ' + data.totalChecked + ' Orders Need Review (Δ ' + fmtMoney(data.totalDelta) + ')';
    } else {
      pill.className = 'status-pill completed';
      pill.textContent = 'All ' + data.totalChecked + ' Invoice Totals Balanced';
    }

    var html = '';
    for (var i = 0; i < data.rows.length; i++) {
      var r = data.rows[i];
      var badge = r.matched
        ? '<span class="status-pill completed">Matched</span>'
        : '<span class="status-pill cancelled">Mismatch</span>';

      if (r.lineGstSource === 'unavailable') badge = 'GST unavailable';
      if (r.lineGstSource === 'reconstructed') badge += ' (GST reconstructed)';
      var deltaStr = (r.delta > 0 ? '+' : '') + fmtMoney(r.delta);
      var deltaStyle = r.matched ? 'color:#15803d' : 'color:#b91c1c;font-weight:700';

      html += '<tr>' +
        '<td><a class="btn-link" href="' + escapeHtml(registerDocumentUrl('/orders/' + Number(r.orderId) + '/invoice')) +
        '" target="_blank">#' + Number(r.orderId) + ' &nearr;</a></td>' +
        '<td>' + escapeHtml(r.date) + '</td>' +
        '<td>' + escapeHtml(r.customer) + '</td>' +
        '<td>' + (r.coupon ? '<span class="gst-badge">' + escapeHtml(r.coupon) + '</span>' : '-') + '</td>' +
        '<td class="r">' + fmtMoney(r.ledgerSubtotal) + '</td>' +
        '<td class="r">-' + fmtMoney(r.ledgerDiscount) + '</td>' +
        '<td class="r">' + fmtMoney(r.ledgerTax) + '</td>' +
        '<td class="r"><strong>' + fmtMoney(r.ledgerTotal) + '</strong></td>' +
        '<td class="r">-' + fmtMoney(r.invoiceDiscount) + '</td>' +
        '<td class="r">' + fmtMoney(r.invoiceTax) + '</td>' +
        '<td class="r"><strong>' + fmtMoney(r.invoiceTotal) + '</strong></td>' +
        '<td class="r" style="' + deltaStyle + '">' + deltaStr + '</td>' +
        '<td>' + badge + '</td>' +
        '</tr>';
    }
    document.querySelector('#recon-table tbody').innerHTML = html;
  });
}

function showTab(which) {
  var tabs = ['new', 'orders', 'khata', 'audit'];
  for (var i = 0; i < tabs.length; i++) {
    var t = tabs[i];
    document.getElementById('view-' + t).style.display = (t === which) ? '' : 'none';
    document.getElementById('tab-' + t).className = (t === which) ? 'tab-link active' : 'tab-link';
  }
  if (which === 'orders') loadOrders();
  if (which === 'khata') loadCustomersDropdown();
  if (which === 'audit') {
    loadGstReconciliation();
    renderInventoryAuditTable();
  }
}

// Event bindings
document.getElementById('tab-new').onclick = function () { showTab('new'); return false; };
document.getElementById('tab-orders').onclick = function () { showTab('orders'); return false; };
document.getElementById('tab-khata').onclick = function () { showTab('khata'); return false; };
document.getElementById('tab-audit').onclick = function () { showTab('audit'); return false; };
document.getElementById('recon-alert-btn').onclick = function () { showTab('audit'); };

document.getElementById('pos-search').oninput = function () {
  document.getElementById('pos-search-status').textContent = '';
  renderCatalogTable();
};

document.getElementById('pos-search').onkeydown = function (event) {
  var code = this.value.trim().toLowerCase();
  if (event.key !== 'Enter' || event.isComposing || !code) return;
  event.preventDefault();
  var status = document.getElementById('pos-search-status');
  if (queuedCheckout()) {
    status.textContent = 'Resolve the queued checkout before adding an item.';
    return;
  }
  var matches = allProducts.filter(function (product) {
    return String(product.sku ?? '').toLowerCase() === code;
  });
  if (matches.length !== 1) {
    status.textContent = 'Enter an exact SKU for one catalog item.';
    this.select();
    return;
  }
  var product = matches[0];
  this.value = '';
  renderCatalogTable();
  if (Number(cartQuantities[product.id] || 0) >= (product.sellable ?? product.stock)) {
    status.textContent = 'No more sellable units of ' + product.name + '.';
    return;
  }
  window.stepQty(product.id, 1);
  status.textContent = 'Added one ' + product.name + '.';
};

var catButtons = document.querySelectorAll('#pos-categories .cat-pill');
for (var cIdx = 0; cIdx < catButtons.length; cIdx++) {
  catButtons[cIdx].onclick = function () {
    activeCategory = this.getAttribute('data-cat');
    for (var j = 0; j < catButtons.length; j++) {
      catButtons[j].className = 'cat-pill';
    }
    this.className = 'cat-pill active';
    renderCatalogTable();
  };
}

var promoChips = document.querySelectorAll('#promo-chips .promo-chip');
for (var pIdx = 0; pIdx < promoChips.length; pIdx++) {
  promoChips[pIdx].onclick = function () {
    document.getElementById('coupon').value = this.getAttribute('data-code');
    updateCartPreview();
  };
}

document.getElementById('coupon').oninput = function () {
  updateCartPreview();
};

document.getElementById('customer-select').onchange = function () {
  var val = this.value;
  var walkinGroup = document.getElementById('walkin-name-group');
  if (val) {
    walkinGroup.style.display = 'none';
  } else {
    walkinGroup.style.display = '';
  }
};

document.getElementById('clear-cart').onclick = function () {
  cartQuantities = {};
  document.getElementById('coupon').value = '';
  document.getElementById('customer').value = '';
  document.getElementById('customer-select').value = '';
  document.getElementById('walkin-name-group').style.display = '';
  document.getElementById('msg').className = '';
  document.getElementById('msg').innerHTML = '';
  renderCatalogTable();
  updateCartPreview();
};

document.getElementById('place').onclick = function () {
  var entry = queuedCheckout();
  if (entry?.rejection) return reviewCheckout(entry);
  if (entry) return syncCheckout(entry, true);

  var items = getSelectedCartItems();
  if (!items.length && !pendingOperation('checkout')) {
    return checkoutStatus('Pick at least one item from the catalog', 'err');
  }

  var selectedCustId = document.getElementById('customer-select').value;
  var payload = {
    items: items,
    customerId: selectedCustId ? Number(selectedCustId) : null,
    customer: document.getElementById('customer').value,
    paymentMode: document.getElementById('payment-mode').value,
    status: document.getElementById('order-status').value,
    coupon: document.getElementById('coupon').value
  };

  if (signedInStaff) {
    entry = {
      payload: payload, key: crypto.randomUUID(), ...registerOrigin()
    };
    try {
      sessionStorage.setItem(checkoutSlot(), JSON.stringify(entry));
    } catch (error) {
      return checkoutStatus('The order could not be saved in this tab. Free browser storage before trying again.', 'err');
    }
    return syncCheckout(entry, true);
  }

  document.getElementById('place').disabled = true;
  postOperation('checkout', '/api/orders', payload, function (status, res) {
    document.getElementById('place').disabled = false;
    checkoutResult(status, res, true);
  });
};

function checkoutResult(status, res, focusInvoice) {
  if (status !== 201) return checkoutStatus(res?.error || 'Order failed', 'err');
  cartQuantities = {};
  var msg = document.getElementById('msg');
  msg.className = 'ok';
  msg.innerHTML = '<strong>Order #' + Number(res.id) + ' placed!</strong> Ledger Total: ' + fmtMoney(res.total) +
    ' &middot; <a href="' + escapeHtml(registerDocumentUrl('/orders/' + Number(res.id) + '/invoice')) +
    '" target="_blank">Open GST Invoice &nearr;</a>';
  if (focusInvoice) msg.querySelector('a').focus();
  loadProducts();
  updateCartPreview();
  loadDashboardSummary();
  loadCustomersDropdown();
}

document.getElementById('btn-filter-orders').onclick = function () {
  loadOrders();
};

document.getElementById('btn-reset-orders').onclick = function () {
  document.getElementById('orders-search').value = '';
  document.getElementById('orders-status').value = 'all';
  document.getElementById('orders-from').value = '';
  document.getElementById('orders-to').value = '';
  loadOrders();
};

document.getElementById('btn-record-settlement').onclick = function () {
  var custId = document.getElementById('settle-customer').value;
  var amount = document.getElementById('settle-amount').value; // string from input
  var mode = document.getElementById('settle-mode').value;
  var note = document.getElementById('settle-note').value;
  var khataMsg = document.getElementById('khata-msg');

  document.getElementById('btn-record-settlement').disabled = true;
  postOperation('settlement', '/api/customers/' + custId + '/settle', {
    amount: amount,
    mode: mode,
    note: note
  }, function (status, res) {
    document.getElementById('btn-record-settlement').disabled = false;
    if (status === 201) {
      khataMsg.className = 'ok';
      khataMsg.textContent = 'Recorded settlement for ' + res.customer.name + '. Updated balance: ' + fmtMoney(res.customer.balance);
      document.getElementById('settle-amount').value = '';
      document.getElementById('settle-note').value = '';
      loadCustomersDropdown();
      loadDashboardSummary();
    } else {
      khataMsg.className = 'err';
      khataMsg.textContent = (res && res.error) ? res.error : 'Failed to record settlement';
    }
  });
};

document.addEventListener('click', function (event) {
  var button = event.target.closest('button');
  if (!button) return;
  var data = button.dataset;
  if (data.step) stepQty(Number(data.id), Number(data.step));
  if (data.cancelId) cancelOrder(Number(data.cancelId));
  if (data.dispatchId) dispatchOrder(Number(data.dispatchId));
  if (data.settleId) prefillSettlement(Number(data.settleId));
});
document.addEventListener('change', function (event) {
  var id = event.target.dataset.qtyId;
  if (id) onQtyInput(Number(id), event.target.value);
});

document.getElementById('staff-form').onsubmit = function (event) {
  event.preventDefault();
  var key = document.getElementById('staff-key');
  post('/api/staff/session', { id: document.getElementById('staff-id').value, key: key.value }, function (status, response) {
    if (status === 200) return window.location.reload();
    document.getElementById('staff-message').textContent = response.error || 'Sign-in failed';
  });
  key.value = '';
};
document.getElementById('staff-sign-out').onclick = function () {
  post('/api/staff/sign-out', {}, function (status) {
    if (status === 204) window.location.reload();
  });
};

function loadRegisterSession() {
  get('/api/staff/session', function (session) {
    if (!session || sessionLoaded) return;
    sessionLoaded = true;
    if (session.required && !session.staff) {
      document.getElementById('staff-sign-in').hidden = false;
      document.getElementById('staff-id').focus();
      return;
    }
    signedInStaff = session.staff;
    document.getElementById('staff-sign-out').hidden = !signedInStaff;
    document.getElementById('register').hidden = false;
    if (signedInStaff?.role === 'accountant') {
      document.getElementById('place').hidden = true;
      document.getElementById('btn-record-settlement').hidden = true;
    }
    startRegister();
  });
}

window.addEventListener('online', function () {
  if (!sessionLoaded) return loadRegisterSession();
  var entry = queuedCheckout();
  if (entry && signedInStaff.role !== 'accountant') {
    if (entry.rejection) {
      if (!catalogLoaded) loadProducts();
      if (!customersLoaded) loadCustomersDropdown();
    } else {
      syncCheckout(entry, false);
    }
  }
});
loadRegisterSession();

function startRegister() {
  if (!signedInStaff || signedInStaff.role === 'manager') {
    document.getElementById('supplier-receipt-panel').hidden = false;
  }
  if (!signedInStaff && pendingOperation('checkout')) {
    document.getElementById('msg').textContent = 'An earlier checkout is unconfirmed. Submit to retry it.';
  }
  if (pendingOperation('settlement') || (signedInStaff && sessionStorage.getItem(legacyOperationSlot('settlement')))) {
    document.getElementById('khata-msg').textContent = 'An earlier settlement is unconfirmed. Submit to retry it.';
  }
  loadProducts();
  loadCustomersDropdown();
  loadDashboardSummary();
  loadGstReconciliation();
  if (signedInStaff && signedInStaff.role !== 'accountant') {
    restoreLegacyCheckout();
    var entry = queuedCheckout();
    if (entry?.rejection) showQueuedCheckout(entry);
    else syncCheckout(entry, false);
  }
}
