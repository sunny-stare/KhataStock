const dates = require('./dates');
const ledger = require('./ledger');

const dayMs = 24 * 60 * 60 * 1000;
const ageBuckets = [
  { key: '0-30', minDays: 0, maxDays: 30 },
  { key: '31-60', minDays: 31, maxDays: 60 },
  { key: '61-90', minDays: 61, maxDays: 90 },
  { key: '91+', minDays: 91, maxDays: null }
];

function emptyBuckets() {
  return { ...Object.fromEntries(ageBuckets.map(({ key }) => [key, 0])), unaged: 0 };
}

function paise(rupees) {
  return Math.round(Number(rupees) * 100);
}

function getKhataAgeing(db, today = dates.today()) {
  const asOf = dates.normalizeDateKey(today);
  const asOfTime = Date.parse(asOf);
  const customers = ledger.listCustomers(db);
  const sources = new Map(customers.map(({ id }) => [Number(id), { billed: 0, dated: 0, buckets: emptyBuckets() }]));
  const returned = new Set((db.saleReturns || []).map(row => Number(row.orderId)));

  for (const order of db.orders || []) {
    const source = sources.get(Number(order.customerId));
    if (!source || order.paymentMode !== 'khata' || order.status === 'cancelled' ||
        order.returnId || returned.has(Number(order.id))) continue;
    const amount = paise(order.total);
    if (!Number.isSafeInteger(amount) || amount <= 0) continue;
    source.billed += amount;

    const age = (asOfTime - Date.parse(dates.normalizeDateKey(order.date))) / dayMs;
    if (!Number.isFinite(age) || age < 0) continue;
    const bucket = ageBuckets.find(({ maxDays }) => maxDays === null || age <= maxDays);
    source.buckets[bucket.key] += amount;
    source.dated += amount;
  }

  const totals = { receivablePaise: 0, creditPaise: 0, bucketsPaise: emptyBuckets() };
  const accounts = customers.map(customer => {
    const source = sources.get(Number(customer.id));
    const balancePaise = paise(customer.balance);
    const receivablePaise = Math.max(0, balancePaise);
    const creditPaise = Math.max(0, -balancePaise);
    const billed = paise(customer.totalBilled);
    const bucketsPaise = emptyBuckets();

    if (source.billed > billed) {
      // The visible orders cannot be reconciled with the current ledger.
      bucketsPaise.unaged = receivablePaise;
    } else {
      // Payments offset oldest dated charges first. Reserve any unaged principal,
      // then keep the newest dated charges up to the remaining balance.
      const unagedPrincipal = billed - source.dated + Math.max(0, paise(customer.openingBalance));
      bucketsPaise.unaged = Math.min(receivablePaise, unagedPrincipal);
      let remaining = receivablePaise - bucketsPaise.unaged;
      for (const { key } of ageBuckets) {
        bucketsPaise[key] = Math.min(remaining, source.buckets[key]);
        remaining -= bucketsPaise[key];
      }
      bucketsPaise.unaged += remaining;
    }

    totals.receivablePaise += receivablePaise;
    totals.creditPaise += creditPaise;
    for (const key of Object.keys(bucketsPaise)) totals.bucketsPaise[key] += bucketsPaise[key];
    return { customerId: customer.id, name: customer.name, balancePaise, receivablePaise, creditPaise, bucketsPaise };
  });

  return { asOf, currency: 'INR', ageBuckets, totals, accounts };
}

module.exports = { getKhataAgeing };
