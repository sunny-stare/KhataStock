const { createHash } = require('node:crypto');
const { readdir, readFile } = require('node:fs/promises');
const path = require('node:path');
const transaction = require('./transaction');

async function migrate(pool) {
  const directory = path.join(__dirname, '../../database/migrations');
  const files = (await readdir(directory)).filter(name => /^\d{3}_[a-z_]+\.sql$/.test(name)).sort();
  if (!files.length || new Set(files.map(name => name.slice(0, 3))).size !== files.length) {
    throw new Error('Expected uniquely numbered PostgreSQL migrations');
  }
  return transaction(pool, 'ISOLATION LEVEL READ COMMITTED', async client => {
    await client.query('SELECT pg_advisory_xact_lock(1263747412, 1)');
    await client.query('CREATE SCHEMA IF NOT EXISTS khatastock');
    await client.query(`
      CREATE TABLE IF NOT EXISTS khatastock.schema_migrations (
        name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const { rows } = await client.query('SELECT name, sha256 FROM khatastock.schema_migrations ORDER BY name');
    if (rows.some((row, index) => row.name !== files[index])) {
      throw new Error('Applied PostgreSQL migrations do not match local migration history');
    }
    const applied = [];
    for (const [index, name] of files.entries()) {
      const sql = (await readFile(path.join(directory, name), 'utf8')).replace(/\r\n/g, '\n');
      const digest = createHash('sha256').update(sql).digest('hex');
      if (rows[index]) {
        if (rows[index].sha256 !== digest) throw new Error('Modified migration: ' + name);
        continue;
      }
      await client.query(sql);
      await client.query('INSERT INTO khatastock.schema_migrations (name, sha256) VALUES ($1, $2)', [name, digest]);
      applied.push(name);
    }
    return applied;
  });
}

module.exports = migrate;
