const { Pool } = require('pg');

function createPool(connectionString) {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  // Idle connections can fail independently of an HTTP request.
  pool.on('error', error => console.error('PostgreSQL pool error (' + (error.code || 'unexpected') + ')'));
  return pool;
}

module.exports = createPool;
