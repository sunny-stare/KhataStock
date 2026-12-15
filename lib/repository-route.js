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

function writeRoute(handler) {
  return async function (req, res, next) {
    try {
      const response = await req.app.locals.repository.transact(db => {
        const value = handler(req, db);
        return { commit: value.status < 400, value };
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
