const fs = require('node:fs');
const path = require('node:path');
const createPool = require('../lib/postgres/pool');
const createRepository = require('../lib/postgres/repository');
const migrate = require('../lib/postgres/migrate');

async function main() {
  const envPath = path.join(__dirname, '..', '.env');
  if (fs.existsSync(envPath)) process.loadEnvFile(envPath);
  const [, , command, source, ...extra] = process.argv;
  if (extra.length || !((command === 'migrate' && !source) || (command === 'import' && source))) {
    throw new Error('Usage: npm run db:migrate or npm run db:import -- <snapshot.json>');
  }
  const url = process.env.KHATASTOCK_DATABASE_URL;
  if (!url) throw new Error('Set KHATASTOCK_DATABASE_URL to your target PostgreSQL database');
  const pool = createPool(url);
  try {
    if (command === 'migrate') {
      console.log(JSON.stringify({ applied: await migrate(pool) }));
      return;
    }
    let snapshot;
    try {
      snapshot = JSON.parse(fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('Could not read a valid JSON snapshot');
    }
    const report = await createRepository(pool).importSnapshot(snapshot);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(error.code ? 'PostgreSQL operation failed (' + error.code + ')' : error.message);
  process.exitCode = 1;
});
