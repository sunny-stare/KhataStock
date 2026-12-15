const test = require('node:test');
const assert = require('node:assert/strict');

const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const orders = require('../lib/orders');
const config = require('../config');

function line(name, price, qty, hsn, gstRate) {
  return { name, sku: name, price, qty, hsn, gstRate };
}

const cases = [
  {
    name: 'CURRENT BEHAVIOUR: invoice for #1001-style 5% and 12% items without a coupon',
    coupon: '',
    items: [
      line('Rice', 640, 1, '1006', 5),
      line('Ghee', 450, 1, '0405', 12)
    ],
    invoiceExpected: {
      subtotal: 1090, discount: 0, tax: 86, cgst: 43, sgst: 43, total: 1176,
      rows: [
        { name: 'Rice', sku: 'Rice', hsn: '1006', qty: 1, price: 640, gstPercent: 5, line: 640, lineTax: 32 },
        { name: 'Ghee', sku: 'Ghee', hsn: '0405', qty: 1, price: 450, gstPercent: 12, line: 450, lineTax: 54 }
      ]
    },
    checkoutExpected: { subtotal: 1090, discount: 0, tax: 86, total: 1176 }
  },
  {
    name: 'CURRENT BEHAVIOUR: invoice for #1002-style SAVE10 order',
    coupon: 'SAVE10',
    items: [
      line('Rice', 640, 1, '1006', 5),
      line('Sunflower oil', 190, 2, '1512', 5)
    ],
    invoiceExpected: {
      subtotal: 1020, discount: 102, tax: 45.9, cgst: 22.95, sgst: 22.95, total: 963.9,
      rows: [
        { name: 'Rice', sku: 'Rice', hsn: '1006', qty: 1, price: 640, gstPercent: 5, line: 640, lineTax: 28.8 },
        { name: 'Sunflower oil', sku: 'Sunflower oil', hsn: '1512', qty: 2, price: 190, gstPercent: 5, line: 380, lineTax: 17.1 }
      ]
    },
    checkoutExpected: { subtotal: 1020, discount: 102, tax: 45.9, total: 963.9 }
  },
  {
    name: 'CURRENT BEHAVIOUR: invoice for #1004-style SAVE10 on ₹2,240 applies the ₹150 cap',
    coupon: 'SAVE10',
    items: [line('Groundnut oil', 1120, 2, '1508', 5)],
    invoiceExpected: {
      subtotal: 2240, discount: 150, tax: 104.5, cgst: 52.25, sgst: 52.25, total: 2194.5,
      rows: [
        { name: 'Groundnut oil', sku: 'Groundnut oil', hsn: '1508', qty: 2, price: 1120, gstPercent: 5, line: 2240, lineTax: 104.5 }
      ]
    },
    checkoutExpected: { subtotal: 2240, discount: 150, tax: 104.5, total: 2194.5 }
  },
  {
    name: 'CURRENT BEHAVIOUR: invoice for #1008-style all-18% order without a coupon',
    coupon: '',
    items: [
      line('Packaged tea', 140, 1, '0902', 18),
      line('Kokum concentrate', 180, 2, '2106', 18)
    ],
    invoiceExpected: {
      subtotal: 500, discount: 0, tax: 90, cgst: 45, sgst: 45, total: 590,
      rows: [
        { name: 'Packaged tea', sku: 'Packaged tea', hsn: '0902', qty: 1, price: 140, gstPercent: 18, line: 140, lineTax: 25.2 },
        { name: 'Kokum concentrate', sku: 'Kokum concentrate', hsn: '2106', qty: 2, price: 180, gstPercent: 18, line: 360, lineTax: 64.8 }
      ]
    },
    checkoutExpected: { subtotal: 500, discount: 0, tax: 90, total: 590 }
  }
];

for (const scenario of cases) {
  test(scenario.name, () => {
    const order = { items: scenario.items, coupon: scenario.coupon };
    const invoiceFigures = invoice.computeInvoiceFigures(order);
    const checkoutFigures = pricing.computeTotals(scenario.items, scenario.coupon);

    assert.deepEqual(invoiceFigures, scenario.invoiceExpected);
    assert.deepEqual(
      {
        subtotal: checkoutFigures.subtotal,
        discount: checkoutFigures.discount,
        tax: checkoutFigures.tax,
        total: checkoutFigures.total
      },
      scenario.checkoutExpected
    );
  });
}

test('invoice uses the checkout HSN slab and capped SAVE10 discount before tax', () => {
  const items = [
    { name: 'Groundnut oil', sku: 'OIL-002', price: 1120, qty: 2, hsn: '1508' }
  ];
  const coupon = 'SAVE10';
  const checkoutFigures = pricing.computeTotals(items, coupon);
  const invoiceFigures = invoice.computeInvoiceFigures({ items, coupon });

  assert.deepEqual(invoiceFigures, {
    subtotal: 2240,
    discount: 150,
    tax: 104.5,
    cgst: 52.25,
    sgst: 52.25,
    total: 2194.5,
    rows: [
      {
        name: 'Groundnut oil',
        sku: 'OIL-002',
        hsn: '1508',
        qty: 2,
        price: 1120,
        gstPercent: 5,
        line: 2240,
        lineTax: 104.5
      }
    ]
  });
  assert.equal(invoiceFigures.subtotal, checkoutFigures.subtotal);
  assert.equal(invoiceFigures.discount, checkoutFigures.discount);
  assert.equal(invoiceFigures.tax, checkoutFigures.tax);
  assert.equal(invoiceFigures.total, checkoutFigures.total);
});

test('reprint preserves the saved checkout figures after coupon and GST rules change', (t) => {
  const items = [line('Groundnut oil', 1120, 2, '1508'), line('Butter', 260, 1, '0405')];
  const coupon = 'SAVE10';
  const totals = pricing.computeTotals(items, coupon);
  const db = { nextOrderId: 1009, orders: [] };
  orders.add(db, { items, coupon, totals });
  const saved = JSON.parse(JSON.stringify(db)).orders[0];
  const original = invoice.computeInvoiceFigures(saved);

  assert.equal(saved.pricingSnapshot.version, 1);
  assert.equal(original.discount, 150);
  assert.equal(original.total, totals.total);
  assert.deepEqual(original.rows.map((row) => row.gstPercent), [5, 12]);
  assert.deepEqual(original.rows.map((row) => row.lineTax), totals.lines.map((item) => item.tax));
  assert.deepEqual([original.cgst, original.sgst], [totals.cgst, totals.sgst]);
  const html = invoice.render(saved);

  t.mock.method(pricing, 'computeTotals', () => { throw new Error('Reprint must use saved pricing'); });
  const oldRate = config.tax.hsnSlabs['1508'];
  const oldActive = config.coupons.SAVE10.active;
  t.after(() => {
    config.tax.hsnSlabs['1508'] = oldRate;
    config.coupons.SAVE10.active = oldActive;
  });
  config.tax.hsnSlabs['1508'] = 18;
  config.coupons.SAVE10.active = false;

  assert.deepEqual(invoice.computeInvoiceFigures(saved), original);
  assert.equal(invoice.render(saved), html);
});

test('legacy invoice preserves billed totals and flags reconstructed GST when rules differ', () => {
  const order = {
    items: [line('Groundnut oil', 1120, 2, '1508')],
    coupon: 'SAVE10',
    subtotal: 2240,
    discount: 120,
    tax: 106,
    total: 2226
  };
  const result = invoice.computeInvoiceFigures(order);
  assert.deepEqual([result.subtotal, result.discount, result.tax, result.total], [2240, 120, 106, 2226]);
  assert.equal(result.rows[0].gstPercent, null);
  assert.equal(result.rows[0].lineTax, null);
  assert.match(invoice.render(order), /original line GST was not recorded/i);
  assert.match(invoice.render(order), /₹2226\.00/);
});

test('legacy invoice labels matching line GST as reconstructed', () => {
  const order = {
    items: [line('Groundnut oil', 1120, 2, '1508')],
    coupon: 'SAVE10',
    subtotal: 2240,
    discount: 150,
    tax: 104.5,
    total: 2194.5
  };
  const result = invoice.computeInvoiceFigures(order);
  assert.equal(result.rows[0].gstPercent, 5);
  assert.equal(result.rows[0].lineTax, 104.5);
  assert.match(invoice.render(order), /line GST was reconstructed/i);
});
