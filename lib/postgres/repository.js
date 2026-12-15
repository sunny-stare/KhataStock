const { isDeepStrictEqual } = require('node:util');
const transaction = require('./transaction');
const { collections, prepare, convert, reconcile } = require('./snapshot');

const writeMode = 'ISOLATION LEVEL READ COMMITTED';
const readMode = 'ISOLATION LEVEL REPEATABLE READ READ ONLY';

async function metadata(client, lock = false) {
  const { rows: [row] } = await client.query(`
    SELECT initialized, next_order_id, next_settlement_id, extras
    FROM khatastock.store WHERE singleton${lock ? ' FOR UPDATE' : ''}
  `);
  if (!row) throw new Error('Missing PostgreSQL store metadata');
  return row;
}

async function readSnapshot(client, row) {
  const db = {
    ...row.extras,
    nextOrderId: Number(row.next_order_id),
    nextSettlementId: Number(row.next_settlement_id)
  };
  for (const [name, table] of Object.entries(collections)) {
    const { rows } = await client.query(`SELECT record FROM khatastock.${table} ORDER BY ordinal, id`);
    db[name] = rows.map(({ record }) => convert(name, record, false));
  }
  return db;
}

async function persist(client, source) {
  const { nextOrderId, nextSettlementId, ...extras } = prepare(source);
  for (const [name, table] of Object.entries(collections)) {
    const records = extras[name].map((record, ordinal) => ({
      id: name === 'auditLog' ? ordinal : Number(record.id),
      ordinal,
      record: convert(name, record, true)
    }));
    delete extras[name];
    await client.query(`
      INSERT INTO khatastock.${table} AS stored (id, ordinal, record)
      SELECT id, ordinal, record
      FROM jsonb_to_recordset($1::jsonb) AS incoming(id bigint, ordinal integer, record jsonb)
      ON CONFLICT (id) DO UPDATE SET ordinal = EXCLUDED.ordinal, record = EXCLUDED.record
      WHERE (stored.ordinal, stored.record) IS DISTINCT FROM (EXCLUDED.ordinal, EXCLUDED.record)
    `, [JSON.stringify(records)]);
    await client.query(`DELETE FROM khatastock.${table} WHERE NOT (id = ANY($1::bigint[]))`,
      [records.map(({ id }) => id)]);
  }
  await client.query(`
    UPDATE khatastock.store SET initialized = true, next_order_id = $1, next_settlement_id = $2, extras = $3
    WHERE singleton
  `, [nextOrderId, nextSettlementId, extras]);
}

function requireInitialized(row) {
  if (!row.initialized) throw new Error('Import a JSON snapshot before starting the PostgreSQL store');
}

function createRepository(pool) {
  return {
    read() {
      return transaction(pool, readMode, async client => {
        const row = await metadata(client);
        requireInitialized(row);
        return readSnapshot(client, row);
      });
    },
    transact(change) {
      return transaction(pool, writeMode, async client => {
        // All writers lock the same row before reading any business records.
        const row = await metadata(client, true);
        requireInitialized(row);
        const db = await readSnapshot(client, row);
        const { commit, value } = change(db);
        if (commit) await persist(client, db);
        return value;
      });
    },
    importSnapshot(source) {
      const db = prepare(source);
      return transaction(pool, writeMode, async client => {
        const row = await metadata(client, true);
        if (row.initialized) throw new Error('PostgreSQL store already initialized');
        const existing = await readSnapshot(client, row);
        if (Object.keys(collections).some(name => existing[name].length)) {
          throw new Error('PostgreSQL import requires empty tables');
        }
        const expected = reconcile(db);
        await persist(client, db);
        const imported = await readSnapshot(client, await metadata(client));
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
