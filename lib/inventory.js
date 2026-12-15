var config = require('../config');

function find(products, id) {
  for (var i = 0; i < products.length; i++) {
    if (products[i].id == id) return products[i];
  }
  return null;
}

exports.find = find;

exports.resolveItems = function (products, rows) {
  if (!Array.isArray(rows) || !rows.length) return { error: 'Pick at least one item' };
  var items = [];
  for (var row of rows) {
    if (!row || !['number', 'string'].includes(typeof row.id) ||
        !['number', 'string'].includes(typeof row.qty) ||
        !/^\d+$/.test(row.id) || !/^\d+$/.test(row.qty) ||
        !Number.isSafeInteger(Number(row.qty)) || Number(row.qty) < 1) {
      return { error: 'Choose a product and a positive whole quantity' };
    }
    var p = find(products, Number(row.id));
    if (!p) return { error: 'Unknown product' };
    items.push({ id: p.id, sku: p.sku, name: p.name, hsn: p.hsn, price: p.price, qty: Number(row.qty) });
  }
  return { items: items };
};

// Vikram (2021-06): sellable stock excludes units held for wholesale quotes
function getSellableStock(product) {
  if (!product) return 0;
  var reserved = Number(product.reserved || 0);
  return Math.max(0, Number(product.stock || 0) - reserved);
}

exports.getSellableStock = getSellableStock;

// returns {ok: true} or {ok: false, msg: '...'}
exports.check = function (products, items) {
  var demand = new Map();
  for (var i = 0; i < items.length; i++) {
    var p = find(products, items[i].id);
    if (!p) return { ok: false, msg: 'Unknown product ' + items[i].id };

    var sellable = getSellableStock(p);
    var qty = items[i].qty;
    if (!Number.isSafeInteger(qty) || qty < 1) return { ok: false, msg: 'Invalid quantity' };
    demand.set(p.id, (demand.get(p.id) || 0) + qty);
    if (demand.get(p.id) > sellable) {
      return {
        ok: false,
        msg: p.name + ' is out of stock (' + sellable + ' sellable available)'
      };
    }
  }
  return { ok: true };
};

// Deducts committed order quantities from physical stock
exports.reserve = function (products, items) {
  for (var i = 0; i < items.length; i++) {
    var p = find(products, items[i].id);
    if (p) {
      p.stock -= Number(items[i].qty);
    }
  }
};

// Reverse a sale without touching wholesale holds
exports.release = function (products, items) {
  for (var i = 0; i < items.length; i++) {
    var p = find(products, items[i].id);
    if (!p) continue;
    p.stock = Number(p.stock) + Number(items[i].qty);
  }
};

exports.summarize = function (products) {
  var totalSkus = products.length;
  var outOfStockCount = 0;
  var lowStockCount = 0;
  var totalValuation = 0;

  for (var i = 0; i < products.length; i++) {
    var p = products[i];
    var sellable = getSellableStock(p);
    var reorder = p.reorderLevel || config.inventory.defaultReorderLevel;

    totalValuation += Number(p.stock || 0) * Number(p.price || 0);
    if (sellable === 0) {
      outOfStockCount++;
    } else if (sellable <= reorder) {
      lowStockCount++;
    }
  }

  return {
    totalSkus: totalSkus,
    outOfStockCount: outOfStockCount,
    lowStockCount: lowStockCount,
    totalValuation: Math.round(totalValuation * 100) / 100
  };
};
