const test = require('node:test');
const assert = require('node:assert/strict');
const { getKhataAgeing } = require('../lib/khata-ageing');

function bill(id, date, total, fields = {}) {
  return { id, customerId: 1, paymentMode: 'khata', status: 'completed', date, total, ...fields };
}

test('ages current Khata bills at inclusive calendar-day cutoffs', () => {
  const db = {
    customers: [{ id: 1, name: 'Boundary account', totalBilled: 28 }],
    orders: [
      bill(1, '31/03/2025', 1),  // 0 days
      bill(2, '2025-03-01', 2, { status: 'pending' }),
      bill(3, '28/02/2025', 3), // 31 days
      bill(4, '2025-01-30', 4),
      bill(5, '29/01/2025', 5), // 61 days
      bill(6, '2024-12-31', 6),
      bill(7, '30/12/2024', 7), // 91 days
      bill(8, '2025-03-01', 100, { status: 'cancelled' }),
      bill(9, '2025-03-01', 100, { returnId: 101 }),
      bill(10, '2025-03-01', 100, { paymentMode: 'cash' }),
      bill(11, '2025-03-01', 100)
    ],
    saleReturns: [{ id: 102, orderId: 11 }]
  };
  const before = structuredClone(db);
  const report = getKhataAgeing(db, '31/03/2025');
  const bucketsPaise = { '0-30': 300, '31-60': 700, '61-90': 1100, '91+': 700, unaged: 0 };
  assert.equal(report.asOf, '2025-03-31');
  assert.equal(report.currency, 'INR');
  assert.deepEqual(report.ageBuckets.map(({ minDays, maxDays }) => [minDays, maxDays]),
    [[0, 30], [31, 60], [61, 90], [91, null]]);
  assert.deepEqual(report.accounts, [{
    customerId: 1, name: 'Boundary account', balancePaise: 2800, receivablePaise: 2800, creditPaise: 0, bucketsPaise
  }]);
  assert.deepEqual(report.totals, { receivablePaise: 2800, creditPaise: 0, bucketsPaise });
  assert.deepEqual(db, before);

  const leap = {
    customers: [{ id: 1, name: 'Leap account', totalBilled: 1 }],
    orders: [bill(1, '29/02/2024', 1)]
  };
  assert.equal(getKhataAgeing(leap, '2024-03-30').accounts[0].bucketsPaise['0-30'], 100);
  assert.equal(getKhataAgeing(leap, '2024-03-31').accounts[0].bucketsPaise['31-60'], 100);
});

test('applies pooled payments oldest first while retaining unattributed debt and customer credits', () => {
  const db = {
    customers: [
      { id: 1, name: 'Part paid', openingBalance: 10, totalBilled: 100, totalSettled: 25.01 },
      { id: 2, name: 'Credit', totalBilled: 20, totalSettled: 40.05 },
      { id: 3, name: 'Unreconciled', totalBilled: 15 },
      { id: 4, name: 'Opening credit', openingBalance: -5, totalBilled: 20 }
    ],
    orders: [
      bill(1, '2025-03-01', 30),
      bill(2, '2024-12-10', 20),
      bill(3, '2025-02-30', 10),
      bill(4, '2025-04-01', 10),
      bill(5, '2025-03-01', 20, { customerId: 2 }),
      bill(6, '2025-01-13', 30, { customerId: 3 }),
      bill(7, '2025-01-13', 10, { customerId: 4 }),
      bill(8, '2025-03-01', 10, { customerId: '4' })
    ]
  };
  const result = getKhataAgeing(db, '2025-03-31');
  const [partPaid, credit, unreconciled, openingCredit] = result.accounts;
  assert.deepEqual(partPaid.bucketsPaise, { '0-30': 2499, '31-60': 0, '61-90': 0, '91+': 0, unaged: 6000 });
  assert.deepEqual(credit.bucketsPaise, { '0-30': 0, '31-60': 0, '61-90': 0, '91+': 0, unaged: 0 });
  assert.equal(credit.creditPaise, 2005);
  assert.equal(unreconciled.bucketsPaise.unaged, 1500);
  assert.deepEqual(openingCredit.bucketsPaise, { '0-30': 1000, '31-60': 0, '61-90': 500, '91+': 0, unaged: 0 });
  assert.deepEqual(result.totals, {
    receivablePaise: 11499, creditPaise: 2005,
    bucketsPaise: { '0-30': 3499, '31-60': 0, '61-90': 500, '91+': 0, unaged: 7500 }
  });
  for (const account of result.accounts) {
    assert.equal(Object.values(account.bucketsPaise).reduce((total, amount) => total + amount, 0), account.receivablePaise);
  }
});
