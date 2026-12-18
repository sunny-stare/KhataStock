const { timingSafeEqual } = require('node:crypto');

const tokenPattern = /^[a-f0-9]{64}$/i;
const bearerPattern = /^Bearer ([a-f0-9]{64})$/i;

function configuredStaffRole(env = process.env) {
  const roles = ['cashier', 'manager', 'accountant'];
  const credentials = new Map();
  const tokens = new Set();
  for (const role of roles) {
    const name = 'KHATASTOCK_' + role.toUpperCase() + '_TOKEN';
    const token = env[name];
    if (!token) continue;
    if (!tokenPattern.test(token)) throw new Error(name + ' must be a 64-character hex token');
    if (tokens.has(token)) throw new Error('Staff roles must use distinct tokens');
    tokens.add(token);
    credentials.set(role, Buffer.from(token));
  }
  if (!credentials.size) return null;

  return function staffRole(header) {
    const token = bearerPattern.exec(header || '')?.[1];
    if (!token) return null;
    const supplied = Buffer.from(token);
    for (const [role, expected] of credentials) {
      if (timingSafeEqual(supplied, expected)) return role;
    }
    return null;
  };
}

function requireRole(...allowed) {
  return function (req, res, next) {
    const staffRole = req.app.locals.staffRole;
    if (!req.app.locals.staffAccounts && !staffRole) return next();
    const role = req.staff?.role || staffRole?.(req.get('Authorization'));
    if (!role) {
      res.set('WWW-Authenticate', 'Bearer');
      return res.status(401).json({ error: 'Staff credentials required' });
    }
    if (!allowed.includes(role)) return res.status(403).json({ error: 'Staff action forbidden' });
    next();
  };
}

module.exports = { configuredStaffRole, requireRole };
