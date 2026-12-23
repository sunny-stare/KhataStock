const fs = require('node:fs');
const path = require('node:path');
const createPool = require('../lib/postgres/pool');
const createRepository = require('../lib/postgres/repository');
const migrate = require('../lib/postgres/migrate');
const history = require('../lib/history');
const { reconcile } = require('../lib/postgres/snapshot');

async function main() {
  const envPath = path.join(__dirname, '..', '.env');
  if (fs.existsSync(envPath)) process.loadEnvFile(envPath);
  const [, , command, source, ...extra] = process.argv;
  if (extra.length || !((['migrate', 'verify'].includes(command) && !source) ||
      (['import', 'backup'].includes(command) && source))) {
    throw new Error('Usage: db:migrate, db:verify, db:import -- <snapshot.json>, or db:backup -- <new-file.json>');
  }
  const url = process.env.KHATASTOCK_DATABASE_URL;
  if (!url) throw new Error('Set KHATASTOCK_DATABASE_URL to your target PostgreSQL database');
  const pool = createPool(url);
  try {
    if (command === 'migrate') {
      console.log(JSON.stringify({ applied: await migrate(pool) }));
      return;
    }
    const repository = createRepository(pool, process.env.KHATASTOCK_STORE_ID || undefined);
    if (command === 'backup' || command === 'verify') {
      const snapshot = await repository.read();
      const report = { ...reconcile(snapshot), history: history.verify(snapshot) };
      if (command === 'backup') {
        fs.writeFileSync(source, JSON.stringify(snapshot) + '\n', { flag: 'wx', mode: 0o600 });
      }
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    let snapshot;
    try {
      snapshot = JSON.parse(fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('Could not read a valid JSON snapshot');
    }
    const report = await repository.importSnapshot(snapshot);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(error.code ? 'PostgreSQL operation failed (' + error.code + ')' : error.message);
  process.exitCode = 1;
});
