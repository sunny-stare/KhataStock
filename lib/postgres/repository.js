const { isDeepStrictEqual } = require('node:util');
const transaction = require('./transaction');
const { collections, prepare, convert, reconcile } = require('./snapshot');
const history = require('../history');
const { defaultStoreId, validStoreId } = require('../store-id');

const historyTables = {
  journal: 'journal',
  movements: 'stock_movements',
  operations: 'operation_keys',
  supplierReceipts: 'supplier_receipts',
  saleReturns: 'sale_returns'
};

const writeMode = 'ISOLATION LEVEL READ COMMITTED';
const readMode = 'ISOLATION LEVEL REPEATABLE READ READ ONLY';

async function metadata(client, storeId, lock = false) {
  const { rows: [row] } = await client.query(`
    SELECT initialized, next_order_id, next_settlement_id, extras
    FROM khatastock.store WHERE store_id = $1${lock ? ' FOR UPDATE' : ''}
  `, [storeId]);
  if (!row) throw new Error('Missing PostgreSQL store: ' + storeId);
  return row;
}

async function readSnapshot(client, storeId, row) {
  const db = {
    ...row.extras,
    nextOrderId: Number(row.next_order_id),
    nextSettlementId: Number(row.next_settlement_id)
  };
  for (const [name, table] of Object.entries(collections)) {
    const { rows } = await client.query(`SELECT record FROM khatastock.${table} WHERE store_id = $1 ORDER BY ordinal, id`, [storeId]);
    db[name] = rows.map(({ record }) => convert(name, record, false));
  }
  for (const [name, table] of Object.entries(historyTables)) {
    const { rows } = await client.query(`SELECT record FROM khatastock.${table} WHERE store_id = $1 ORDER BY ordinal`, [storeId]);
    db[name] = rows.map(({ record }) => record);
  }
  return db;
}

async function persist(client, storeId, source, previousHistory = {}) {
  const { nextOrderId, nextSettlementId, ...extras } = prepare(source);
  for (const [name, table] of Object.entries(collections)) {
    const records = extras[name].map((record, ordinal) => ({
      id: name === 'auditLog' ? ordinal : Number(record.id),
      ordinal,
      record: convert(name, record, true)
    }));
    delete extras[name];
    await client.query(`
      INSERT INTO khatastock.${table} AS stored (store_id, id, ordinal, record)
      SELECT $2, id, ordinal, record
      FROM jsonb_to_recordset($1::jsonb) AS incoming(id bigint, ordinal integer, record jsonb)
      ON CONFLICT (store_id, id) DO UPDATE SET ordinal = EXCLUDED.ordinal, record = EXCLUDED.record
      WHERE (stored.ordinal, stored.record) IS DISTINCT FROM (EXCLUDED.ordinal, EXCLUDED.record)
    `, [JSON.stringify(records), storeId]);
    await client.query(`DELETE FROM khatastock.${table} WHERE store_id = $1 AND NOT (id = ANY($2::bigint[]))`,
      [storeId, records.map(({ id }) => id)]);
  }
  for (const [name, table] of Object.entries(historyTables)) {
    const records = extras[name];
    delete extras[name];
    const previous = previousHistory[name] ?? [];
    if (!isDeepStrictEqual(records.slice(0, previous.length), previous)) {
      throw new Error('Cannot rewrite ' + name);
    }
    const added = records.slice(previous.length);
    if (!added.length) continue;
    await client.query(`
      INSERT INTO khatastock.${table} (store_id, ordinal, record)
      SELECT $3, ordinality + $2::bigint - 1, record
      FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS entry(record, ordinality)
    `, [JSON.stringify(added), previous.length, storeId]);
  }
  await client.query(`
    UPDATE khatastock.store SET initialized = true, next_order_id = $1, next_settlement_id = $2, extras = $3
    WHERE store_id = $4
  `, [nextOrderId, nextSettlementId, extras, storeId]);
}

function requireInitialized(row) {
  if (!row.initialized) throw new Error('Import a JSON snapshot before starting the PostgreSQL store');
}

function createRepository(pool, storeId = defaultStoreId) {
  if (!validStoreId(storeId)) throw new Error('Invalid store ID');

  function transactStores(ids, change) {
    return transaction(pool, writeMode, async client => {
      // Take all store locks in the same order, including for opposite-direction transfers.
      const rows = new Map();
      for (const id of [...ids].sort()) {
        const row = await metadata(client, id, true);
        requireInitialized(row);
        rows.set(id, row);
      }
      const snapshots = [];
      const previousHistory = [];
      for (const id of ids) {
        const db = await readSnapshot(client, id, rows.get(id));
        snapshots.push(db);
        previousHistory.push(Object.fromEntries(Object.keys(historyTables).map(name =>
          [name, structuredClone(db[name])])));
      }
      const { commit, value } = change(...snapshots);
      if (commit) {
        for (const [index, id] of ids.entries()) {
          await persist(client, id, snapshots[index], previousHistory[index]);
        }
      }
      return value;
    });
  }

  return {
    forStore(id) {
      return createRepository(pool, id);
    },
    read() {
      return transaction(pool, readMode, async client => {
        const row = await metadata(client, storeId);
        requireInitialized(row);
        return readSnapshot(client, storeId, row);
      });
    },
    transact(change) {
      return transactStores([storeId], change);
    },
    transactWith(destination, change) {
      if (!validStoreId(destination) || destination === storeId) throw new Error('Invalid destination store');
      return transactStores([storeId, destination], change);
    },
    async importSnapshot(source) {
      const db = prepare(source);
      history.seed(db);
      history.verify(db);
      return transaction(pool, writeMode, async client => {
        await client.query(`
          INSERT INTO khatastock.store (store_id, next_order_id, next_settlement_id)
          VALUES ($1, $2, $3) ON CONFLICT (store_id) DO NOTHING
        `, [storeId, db.nextOrderId, db.nextSettlementId]);
        const row = await metadata(client, storeId, true);
        if (row.initialized) throw new Error('PostgreSQL store already initialized');
        const existing = await readSnapshot(client, storeId, row);
        if ([...Object.keys(collections), ...Object.keys(historyTables)].some(name => existing[name].length)) {
          throw new Error('PostgreSQL import requires empty tables');
        }
        const expected = reconcile(db);
        await persist(client, storeId, db);
        const imported = await readSnapshot(client, storeId, await metadata(client, storeId));
        const actual = reconcile(imported);
        if (!isDeepStrictEqual(imported, db) || !isDeepStrictEqual(actual, expected)) {
          throw new Error('PostgreSQL import reconciliation failed');
        }
        return actual;
      });
    }
  };
}

module.exports = createRepository;
