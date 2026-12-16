const { createHash } = require('node:crypto');

function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
  }
  return value;
}

function fingerprint(body, target) {
  return createHash('sha256').update(JSON.stringify([target, ordered(body ?? {})])).digest('hex');
}

module.exports = { fingerprint, validKey: /^[A-Za-z0-9._:-]{1,128}$/ };
