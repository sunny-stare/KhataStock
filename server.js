var express = require('express');
var bodyParser = require('body-parser');
var path = require('path');
var envPath = path.join(__dirname, '.env');
if (require.main === module && require('fs').existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

var config = require('./config');
var store = require('./lib/store');
var orders = require('./lib/orders');
var invoice = require('./lib/invoice');
var { readRoute } = require('./lib/repository-route');
var { configuredStaffRole } = require('./lib/staff-access');

var productRoutes = require('./routes/products');
var orderRoutes = require('./routes/orders');
var customerRoutes = require('./routes/customers');
var reportRoutes = require('./routes/reports');

function createApp(repository = store, staffRole = configuredStaffRole()) {
  var app = express();
  app.locals.repository = repository;
  app.locals.staffRole = staffRole;
  app.use(bodyParser.json());
  app.use(express.static(path.join(__dirname, 'public')));

  app.use('/api', productRoutes);
  app.use('/api', orderRoutes);
  app.use('/api', customerRoutes);
  app.use('/api', reportRoutes);

  app.get('/orders/:id/invoice', readRoute(function (req, res, db) {
    var order = orders.get(db, req.params.id);
    if (!order) return res.status(404).send('Order not found');
    res.send(invoice.render(order));
  }));

  return app;
}

async function start() {
  var staffRole = configuredStaffRole();
  var url = process.env.KHATASTOCK_DATABASE_URL;
  var postgres = !config.demo && url;
  var repository = store;
  if (postgres) {
    var pool = require('./lib/postgres/pool')(url);
    repository = require('./lib/postgres/repository')(pool);
    try {
      await repository.read();
    } catch (error) {
      await pool.end();
      throw error;
    }
  }
  var mode = config.demo ? 'in-memory demo' : (postgres ? 'PostgreSQL' : 'local database');
  var app = createApp(repository, staffRole);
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
