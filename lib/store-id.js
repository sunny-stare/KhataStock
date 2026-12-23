const defaultStoreId = 'default';

function validStoreId(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,62}$/.test(value);
}

module.exports = { defaultStoreId, validStoreId };
