const { isDeepStrictEqual } = require('node:util');

function integer(value) {
  if (!Number.isSafeInteger(value)) throw new Error('Expected a safe integer in store history');
  return value;
}

function paise(value) {
  const rounded = integer(Math.round((value ?? 0) * 100));
  if (rounded / 100 !== (value ?? 0)) throw new Error('Expected exact paise in store history');
  return rounded;
}

function current(db) {
  return {
    journal: db.customers.map(row => ({
      entityId: Number(row.id),
      opening: paise(row.openingBalance),
      billed: paise(row.totalBilled),
      settled: paise(row.totalSettled)
    })),
    movements: db.products.map(row => ({
      entityId: Number(row.id),
      onHand: integer(Number(row.stock ?? 0)),
      held: integer(Number(row.reserved ?? 0))
    }))
  };
}

function seed(db) {
  if (db.journal == null || db.movements == null) {
    for (const [name, rows] of Object.entries(current(db))) {
      db[name] ??= rows.map(row => ({ ...row, kind: 'opening', referenceId: row.entityId }));
    }
  }
  db.operations ??= [];
  db.supplierReceipts ??= [];
  db.saleReturns ??= [];
}

function record(db, before, kind, referenceId) {
  const after = current(db);
  for (const [name, rows] of Object.entries(after)) {
    const prior = new Map(before[name].map(row => [row.entityId, row]));
    for (const { entityId, ...values } of rows) {
      const delta = Object.fromEntries(Object.entries(values).map(([field, amount]) =>
        [field, integer(amount - prior.get(entityId)[field])]));
      if (Object.values(delta).some(Boolean)) {
        db[name].push({ entityId, kind, referenceId, ...delta });
      }
    }
  }
}

function verify(db) {
  const actual = current(db);
  const rebuilt = {};
  for (const [name, rows] of Object.entries(actual)) {
    const totals = new Map(rows.map(({ entityId, ...values }) =>
      [entityId, Object.fromEntries(Object.keys(values).map(field => [field, 0]))]));
    const opened = new Set();
    for (const entry of db[name]) {
      const total = totals.get(entry.entityId);
      if (!total) throw new Error('Unknown entity in ' + name);
      if (entry.kind === 'opening' && !opened.has(entry.entityId)) {
        opened.add(entry.entityId);
      } else if (entry.kind === 'opening' || !opened.has(entry.entityId)) {
        throw new Error('Invalid opening entry in ' + name);
      }
      for (const field of Object.keys(total)) total[field] = integer(total[field] + integer(entry[field]));
    }
    for (const { entityId, ...values } of rows) {
      if (!opened.has(entityId) || !isDeepStrictEqual(totals.get(entityId), values)) {
        throw new Error('Rebuilt ' + name + ' differs for entity ' + entityId);
      }
    }
    rebuilt[name] = [...totals].map(([entityId, values]) => ({ entityId, ...values }));
  }
  return {
    journalEntries: db.journal.length,
    stockMovements: db.movements.length,
    operationKeys: db.operations.length,
    accounts: rebuilt.journal.map(({ entityId, opening, billed, settled }) =>
      ({ id: entityId, balancePaise: integer(opening + billed - settled) })),
    stock: rebuilt.movements.map(({ entityId, onHand, held }) =>
      ({ id: entityId, onHand, held, sellable: Math.max(0, onHand - held) }))
  };
}

module.exports = { current, seed, record, verify };
