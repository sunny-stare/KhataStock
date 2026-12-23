const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { defaultStoreId, validStoreId } = require('./store-id');

const cookie = 'khatastock_session';
const lifetime = 8 * 60 * 60 * 1000;
const roles = ['cashier', 'manager', 'accountant'];
const hex = /^[a-f0-9]{64}$/;
const cookieOptions = { httpOnly: true, sameSite: 'strict', path: '/' };

function configuredAccounts(raw) {
  if (!raw) return null;
  let entries;
  try {
    entries = JSON.parse(raw);
  } catch {
    throw new Error('KHATASTOCK_STAFF_ACCOUNTS must be valid JSON');
  }
  if (!Array.isArray(entries) || !entries.length) throw new Error('Configure at least one staff account');

  const accounts = new Map();
  const hashes = new Set();
  for (const entry of entries) {
    const { id, role, keyHash, storeIds } = entry || {};
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) ||
        !roles.includes(role) || typeof keyHash !== 'string' || !hex.test(keyHash) ||
        accounts.has(id) || hashes.has(keyHash)) {
      throw new Error('Staff accounts require unique IDs and key hashes, and a valid role');
    }
    if (storeIds !== undefined && (!Array.isArray(storeIds) || !storeIds.length ||
        !storeIds.every(validStoreId) || new Set(storeIds).size !== storeIds.length)) {
      throw new Error('Staff storeIds must be a nonempty list of unique store IDs');
    }
    accounts.set(id, { staff: { id, role, ...(storeIds && { storeIds }) }, hash: Buffer.from(keyHash, 'hex') });
    hashes.add(keyHash);
  }
  return accounts;
}

function sessionId(req) {
  return /(?:^|;\s*)khatastock_session=([a-f0-9]{64})(?:;|$)/.exec(req.get('Cookie') || '')?.[1];
}

function requestHeader(req, res, next) {
  if (req.get('X-KhataStock-Request') !== '1') return res.status(403).json({ error: 'Request header required' });
  next();
}

function mountStaffSessions(app, accounts) {
  const sessions = new Map();
  const missingHash = Buffer.alloc(32);

  app.use('/api/staff', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/staff/session', (req, res) => {
    res.json({ required: !!accounts, staff: lookup(req) });
  });
  app.post('/api/staff/session', requestHeader, (req, res) => {
    if (!accounts) return res.sendStatus(404);
    const { id, key } = req.body || {};
    const account = typeof id === 'string' && accounts.get(id);
    if (typeof key !== 'string' || !hex.test(key) ||
        !timingSafeEqual(createHash('sha256').update(key).digest(), account?.hash || missingHash) ||
        !account) {
      return res.status(401).json({ error: 'Invalid staff ID or access key' });
    }
    const now = Date.now();
    for (const [token, session] of sessions) {
      if (session.expires <= now) sessions.delete(token);
    }
    sessions.delete(sessionId(req));
    if (sessions.size >= 1000) return res.status(503).json({ error: 'Staff session limit reached' });
    const token = randomBytes(32).toString('hex');
    sessions.set(token, { staff: account.staff, expires: now + lifetime });
    res.cookie(cookie, token, { ...cookieOptions, secure: req.secure, maxAge: lifetime });
    res.json({ staff: account.staff });
  });
  app.post('/api/staff/sign-out', requestHeader, (req, res) => {
    sessions.delete(sessionId(req));
    res.clearCookie(cookie, { ...cookieOptions, secure: req.secure });
    res.sendStatus(204);
  });

  function lookup(req) {
    const session = sessions.get(sessionId(req));
    return session && session.expires > Date.now() ? session.staff : null;
  }

  return function requireStaff(req, res, next) {
    if (!accounts) return next();
    res.set('Cache-Control', 'no-store');
    req.staff = lookup(req);
    if (!req.staff) return res.status(401).json({ error: 'Staff sign-in required' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return requestHeader(req, res, next);
    next();
  };
}

function staffStores(staff) {
  return staff?.storeIds ?? [defaultStoreId];
}

module.exports = { configuredAccounts, mountStaffSessions, staffStores };
