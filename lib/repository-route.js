const history = require('./history');
const { fingerprint, validKey } = require('./operation');

// Repositories accept synchronous mutations of a private state. A response
// becomes visible only after the repository has committed the accepted change.
function readRoute(handler) {
  return async function (req, res, next) {
    try {
      const db = await req.app.locals.repository.read();
      handler(req, res, db);
    } catch (error) {
      next(error);
    }
  };
}

function writeRoute(handler, { kind, keyed = false } = {}) {
  return async function (req, res, next) {
    try {
      const key = keyed ? req.get('Idempotency-Key') : undefined;
      if (key !== undefined && !validKey.test(key)) {
        return res.status(400).json({ error: 'Invalid Idempotency-Key' });
      }
      const body = req.staff ? { staffId: req.staff.id, request: req.body ?? null } : req.body;
      const digest = key && fingerprint(body, req.params.id ?? null);
      const response = await req.app.locals.repository.transact(db => {
        if (kind) history.seed(db);
        const prior = key && db.operations.find(entry => entry.kind === kind && entry.key === key);
        if (prior) {
          const value = prior.digest === digest
            ? prior.response
            : reply(409, { error: 'Idempotency-Key already used for a different request' });
          return { commit: false, value };
        }
        const before = kind && history.current(db);
        const value = handler(req, db);
        if (value.status >= 400) return { commit: false, value };
        if (kind) history.record(db, before, kind, Number(value.body.settlement?.id ?? value.body.id));
        if (key) {
          db.operations.push({ kind, key, digest, response: JSON.parse(JSON.stringify(value)) });
        }
        return { commit: true, value };
      });
      res.status(response.status).json(response.body);
    } catch (error) {
      next(error);
    }
  };
}

function reply(status, body) {
  return { status, body };
}

module.exports = { readRoute, writeRoute, reply };
