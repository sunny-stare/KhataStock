const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { createApp } = require('../server');
const dates = require('../lib/dates');
const { getDemandForecast } = require('../lib/demand-forecast');
const { getReorderSuggestions } = require('../lib/reorder-suggestions');
const { configuredAccounts } = require('../lib/staff-sessions');
const { products } = require('../fixtures/demo.json');

const today = '26/02/2025';
const forecastPath = '/api/reports/demand-forecast';
const reorderPath = '/api/reports/reorder-suggestions';

function salesHistory(name, quantities) {
  const mondays = ['30/12/2024', '2025-01-06', '2025-01-13', '2025-01-20',
    '2025-01-27', '2025-02-03', '2025-02-10', '2025-02-17'];
  return {
    products: [{ ...products[0], name }, products[1], products[2]],
    orders: quantities.flatMap((qty, index) => qty ? [{
      id: 1001 + index,
      date: mondays[index],
      status: index === 7 ? 'cancelled' : 'completed',
      customer: 'Synthetic customer',
      items: [{ id: '1', qty: String(qty - 1) }, { id: 1, qty: 1 }]
    }] : [])
  };
}

test('forecasts complete weeks and scores rolling predictions against the previous week', t => {
  const db = salesHistory('North rice', [2, 6, 2, 6, 2, 6, 2, 6]);
  db.orders.at(-1).items.push({ id: 2, qty: 8 }, { id: 2, qty: -1 });
  db.orders.push(...['2025-02-24', '2025-03-03', '2025-02-30'].map(date => ({
    date, items: [{ id: 1, qty: 100 }]
  })));

  const result = getDemandForecast(db, today);
  assert.equal(result.historyStart, '2024-12-30');
  assert.equal(result.weekStart, '2025-02-24');
  assert.equal(result.enoughHistory, true);
  assert.deepEqual(result.products.map(row => row.forecastUnits), [4, 2, null]);
  assert.deepEqual(result.evaluation, {
    heldOutStart: '2025-01-27', observations: 4, forecastMae: 2, baselineMae: 4
  });
  t.diagnostic(JSON.stringify(result.evaluation));

  const changingDemand = salesHistory('North rice', [4, 0, 0, 0, 8, 0, 0, 0]);
  const changing = getDemandForecast(changingDemand, today);
  assert.equal(changing.products[0].forecastUnits, 2);
  assert.equal(changing.evaluation.forecastMae, 3.25);
  assert.equal(changing.evaluation.baselineMae, 4);

  db.orders.shift();
  const shortHistory = getDemandForecast(db, today);
  assert.equal(shortHistory.enoughHistory, false);
  assert.deepEqual(shortHistory.products.map(row => row.forecastUnits), [null, null, null]);
  assert.equal(shortHistory.evaluation.observations, 0);
  assert.equal(shortHistory.evaluation.forecastMae, null);
  assert.equal(shortHistory.evaluation.baselineMae, null);
});

test('reorder suggestions deduct sellable stock and round the remaining lead-time demand', t => {
  t.mock.method(dates, 'today', () => today);
  const db = salesHistory('North rice', [2, 6, 2, 6, 2, 6, 2, 7]);
  const before = structuredClone(db);
  const report = getReorderSuggestions(db, 7);
  assert.equal(report.leadTimeDays, 7);
  assert.equal(report.weekStart, '2025-02-24');
  assert.deepEqual(report.products[0], {
    productId: 1, sku: 'DEMO-01', name: 'North rice', forecastUnits: 4.25,
    sellableUnits: 1, leadTimeDemandUnits: 4.25, suggestedOrderUnits: 4
  });
  assert.equal(report.products[1].leadTimeDemandUnits, null);
  assert.equal(report.products[1].suggestedOrderUnits, null);
  assert.equal(getReorderSuggestions(db, 3).products[0].suggestedOrderUnits, 1);
  assert.equal(getReorderSuggestions(db, 14).products[0].suggestedOrderUnits, 8);
  assert.equal(getReorderSuggestions(db, 0).products[0].suggestedOrderUnits, 0);
  assert.deepEqual(db, before);

  db.products[0].stock = 8;
  assert.equal(getReorderSuggestions(db, 7).products[0].suggestedOrderUnits, 0);
  db.products[0].stock = 1;
  const held = getReorderSuggestions(db, 7).products[0];
  assert.equal(held.sellableUnits, 0);
  assert.equal(held.suggestedOrderUnits, 5);

  const flat = salesHistory('North rice', [4, 4, 4, 4, 4, 4, 4, 4]);
  flat.products[0].stock = 6;
  assert.equal(getReorderSuggestions(flat, 7).products[0].suggestedOrderUnits, 0);
  const inactive = salesHistory('North rice', [4, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(getReorderSuggestions(inactive, 7).products[0].suggestedOrderUnits, 0);
  const high = salesHistory('North rice', Array(8).fill(12));
  assert.equal(getReorderSuggestions(high, Number.MAX_SAFE_INTEGER).products[0].suggestedOrderUnits, null);
  db.orders.shift();
  const shortHistory = getReorderSuggestions(db, 7);
  assert.equal(shortHistory.enoughHistory, false);
  assert.ok(shortHistory.products.every(row => row.suggestedOrderUnits === null));
});

test('forecast and reorder reports read only the signed-in staff member’s selected store', async t => {
  t.mock.method(dates, 'today', () => today);
  const stores = {
    north: salesHistory('North rice', [2, 6, 2, 6, 2, 6, 2, 6]),
    south: salesHistory('South rice', Array(8).fill(12))
  };
  const before = structuredClone(stores);
  const storeReads = [];
  const repository = {
    forStore(id) {
      return {
        read() {
          storeReads.push(id);
          return stores[id];
        }
      };
    }
  };
  const staff = [
    { id: 'north-cashier', role: 'cashier', storeIds: ['north'] },
    { id: 'both-manager', role: 'manager', storeIds: ['north', 'south'] }
  ].map(account => ({ ...account, key: randomBytes(32).toString('hex') }));
  const accounts = configuredAccounts(JSON.stringify(staff.map(({ key, ...account }) => ({
    ...account, keyHash: createHash('sha256').update(key).digest('hex')
  }))));
  const server = createApp(repository, null, accounts).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  async function signIn({ id, key }) {
    const response = await fetch(base + '/api/staff/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-KhataStock-Request': '1' },
      body: JSON.stringify({ id, key })
    });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }

  assert.equal((await fetch(base + forecastPath)).status, 401);
  assert.equal((await fetch(base + reorderPath + '?leadTimeDays=7')).status, 401);
  const cashier = await signIn(staff[0]);
  const manager = await signIn(staff[1]);
  const forbidden = await fetch(base + forecastPath, {
    headers: { Cookie: cashier, 'X-KhataStock-Store': 'south' }
  });
  assert.equal(forbidden.status, 403);
  const forbiddenReorder = await fetch(base + reorderPath + '?leadTimeDays=7', {
    headers: { Cookie: cashier, 'X-KhataStock-Store': 'south' }
  });
  assert.equal(forbiddenReorder.status, 403);
  for (const query of ['', '?leadTimeDays=', '?leadTimeDays=-1', '?leadTimeDays=1.5',
    '?leadTimeDays=7e1', '?leadTimeDays=7&leadTimeDays=8', '?leadTimeDays[]=7', '?leadTimeDays=9007199254740992']) {
    const response = await fetch(base + reorderPath + query, { headers: { Cookie: cashier } });
    assert.equal(response.status, 400, query);
  }
  assert.deepEqual(storeReads, []);

  const north = await fetch(base + forecastPath, { headers: { Cookie: cashier } });
  const south = await fetch(base + forecastPath, {
    headers: { Cookie: manager, 'X-KhataStock-Store': 'south' }
  });
  for (const [response, id, name, units] of [[north, 'north', 'North rice', 4], [south, 'south', 'South rice', 12]]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const data = await response.json();
    assert.equal(data.storeId, id);
    assert.deepEqual(data.products[0], { productId: 1, sku: 'DEMO-01', name, forecastUnits: units });
    assert.equal(data.evaluation.forecastMae, id === 'north' ? 2 : 0);
    assert.doesNotMatch(JSON.stringify(data), /Synthetic customer|1001/);
  }
  for (const [cookie, id, name, units] of [[cashier, 'north', 'North rice', 3], [manager, 'south', 'South rice', 11]]) {
    const response = await fetch(base + reorderPath + '?leadTimeDays=7', {
      headers: { Cookie: cookie, 'X-KhataStock-Store': id }
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const data = await response.json();
    assert.equal(data.storeId, id);
    assert.equal(data.products[0].name, name);
    assert.equal(data.products[0].sellableUnits, 1);
    assert.equal(data.products[0].suggestedOrderUnits, units);
    assert.doesNotMatch(JSON.stringify(data), /Synthetic customer|1001/);
  }
  assert.deepEqual(storeReads, ['north', 'south', 'north', 'south']);
  assert.deepEqual(stores, before);
});
