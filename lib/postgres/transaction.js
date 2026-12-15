async function transaction(pool, mode, work) {
  const client = await pool.connect();
  let discard;
  try {
    await client.query('BEGIN ' + mode);
    const value = await work(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      discard = rollbackError;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

module.exports = transaction;
