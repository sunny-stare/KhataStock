var express = require('express');
var bodyParser = require('body-parser');
var fs = require('fs');
var path = require('path');
var envPath = path.join(__dirname, '.env');
if (require.main === module && fs.existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

var publicDir = path.join(__dirname, 'public');
var buildVersion = require('./package.json').version;
var versionEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
var registerHtml = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8')
  .replace('<!-- build-version -->', () => 'v' + buildVersion.replace(/[&<>]/g, character => versionEntities[character]));

var config = require('./config');
var store = require('./lib/store');
var orders = require('./lib/orders');
var invoice = require('./lib/invoice');
var { readRoute } = require('./lib/repository-route');
var { configuredAccounts, mountStaffSessions, staffStores } = require('./lib/staff-sessions');
var { configuredStaffRole } = require('./lib/staff-access');
var { defaultStoreId } = require('./lib/store-id');

var productRoutes = require('./routes/products');
var orderRoutes = require('./routes/orders');
var customerRoutes = require('./routes/customers');
var stockDocumentRoutes = require('./routes/stock-documents');
var stockTransferRoutes = require('./routes/stock-transfers');
var reportRoutes = require('./routes/reports');
var { sandboxSettings, mountSandboxWebhook } = require('./routes/razorpay-sandbox');

function createApp(repository = store, staffRole = configuredStaffRole(), accounts = configuredAccounts(process.env.KHATASTOCK_STAFF_ACCOUNTS)) {
  function requireRegisterContext(req, res, next) {
    const staffId = req.get('X-KhataStock-Staff') ?? req.query.registerStaff;
    const storeId = req.get('X-KhataStock-Store') ?? req.query.registerStore;
    const browserWrite = req.staff && req.get('Sec-Fetch-Site') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const bound = browserWrite || staffId !== undefined || req.query.registerStore !== undefined;
    if (bound && (!req.staff || staffId !== req.staff.id || typeof storeId !== 'string' || !storeId)) {
      return res.status(403).json({
        code: 'REGISTER_CONTEXT_MISMATCH',
        error: 'Reload the register and sign in to the intended staff account and store.'
      });
    }
    req.registerStore = storeId;
    next();
  }

  function selectStore(req, res, next) {
    const allowed = staffStores(req.staff);
    const id = req.registerStore ?? allowed[0];
    if (!allowed.includes(id) || (!repository.forStore && id !== defaultStoreId)) {
      return res.status(403).json({ error: 'Store access forbidden' });
    }
    req.storeId = id;
    req.repository = repository.forStore ? repository.forStore(id) : repository;
    next();
  }

  var app = express();
  app.locals.repository = repository;
  app.locals.staffRole = accounts ? null : staffRole;
  app.locals.staffAccounts = !!accounts;
  app.disable('x-powered-by');
  app.use(function (req, res, next) {
    res.set('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  if (config.demo && repository === store) {
    var sandbox = sandboxSettings(process.env);
    if (sandbox) mountSandboxWebhook(app, sandbox);
  }
  app.use(bodyParser.json());
  app.get(['/', '/index.html'], function (req, res) {
    res.set('Cache-Control', 'no-cache').type('html').send(registerHtml);
  });
  app.use(express.static(publicDir));

  var requireStaff = mountStaffSessions(app, accounts);
  app.use('/api', requireStaff, requireRegisterContext, selectStore);
  app.use('/api', productRoutes);
  app.use('/api', orderRoutes);
  app.use('/api', customerRoutes);
  app.use('/api', reportRoutes);
  app.use('/api', stockDocumentRoutes);
  app.use('/api', stockTransferRoutes);

  app.get('/orders/:id/invoice', requireStaff, requireRegisterContext, selectStore, readRoute(function (req, res, db) {
    var order = orders.get(db, req.params.id);
    if (!order) return res.status(404).send('Order not found');
    res.send(invoice.render(order));
  }));

  return app;
}

async function start() {
  var accounts = configuredAccounts(process.env.KHATASTOCK_STAFF_ACCOUNTS);
  if (!config.demo && !accounts) throw new Error('Set KHATASTOCK_STAFF_ACCOUNTS before starting persistent mode');
  var staffRole = accounts ? null : configuredStaffRole();
  var url = process.env.KHATASTOCK_DATABASE_URL;
  var postgres = !config.demo && url;
  const storeIds = [...new Set(accounts ? [...accounts.values()].flatMap(({ staff }) => staffStores(staff)) : [defaultStoreId])];
  if (!postgres && storeIds.some(id => id !== defaultStoreId)) throw new Error('Multiple stores require PostgreSQL');
  var repository = store;
  if (postgres) {
    var pool = require('./lib/postgres/pool')(url);
    repository = require('./lib/postgres/repository')(pool);
    try {
      for (const id of storeIds) await repository.forStore(id).read();
    } catch (error) {
      await pool.end();
      throw error;
    }
  }
  var mode = config.demo ? 'in-memory demo' : (postgres ? 'PostgreSQL' : 'local database');
  var app = createApp(repository, staffRole, accounts);
  app.listen(config.port, '127.0.0.1', function () {
    console.log('KhataStock (' + mode + ') listening on http://127.0.0.1:' + this.address().port);
  });
}

if (require.main === module) {
  start().catch(error => {
    console.error(error.code ? 'PostgreSQL startup failed (' + error.code + '). Check connection and migrations.' : error.message);
    process.exitCode = 1;
  });
} else {
  module.exports = createApp();
  module.exports.createApp = createApp;
}
