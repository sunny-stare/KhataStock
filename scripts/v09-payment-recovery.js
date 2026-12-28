const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash, createHmac, randomBytes } = require('node:crypto');
const { readFile, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const {
  DynamoDBClient, CreateTableCommand, DescribeTableCommand, ScanCommand, CreateBackupCommand,
  DescribeBackupCommand, RestoreTableFromBackupCommand, DeleteBackupCommand, DeleteTableCommand
} = require('@aws-sdk/client-dynamodb');

const region = 'ap-south-1';
const targetMs = 15 * 60_000;
const fenceMs = 65_000;
const pollMs = 5000;
const now = () => new Date().toISOString();
const sha256 = value => createHash('sha256').update(value).digest('hex');
const receiverPath = require.resolve('./razorpay-lambda');

function payloads(nonce, secret) {
  const order = 'order_' + nonce;
  const payment = 'pay_' + nonce;
  const refund = 'rfnd_' + nonce;
  function event(name, kind, entity) {
    const raw = Buffer.from(JSON.stringify({ event: name, payload: { [kind]: { entity } } }, null, 2));
    return {
      rawPath: '/webhooks/razorpay/test', requestContext: { http: { method: 'POST' } },
      headers: { 'content-type': 'application/json',
        'x-razorpay-signature': createHmac('sha256', secret).update(raw).digest('hex') },
      isBase64Encoded: true, body: raw.toString('base64')
    };
  }
  return { order, payment, refund,
    capture: event('payment.captured', 'payment',
      { id: payment, order_id: order, amount: 10500, currency: 'INR', status: 'captured' }),
    refundEvent: event('refund.processed', 'refund',
      { id: refund, payment_id: payment, amount: 10500, currency: 'INR', status: 'processed' }) };
}

// Reload the Lambda entry point for each table so its cached handler and SDK
// adapter start fresh. Only this standalone rehearsal process uses these settings.
function receiver(table, fixtures, secret) {
  Object.assign(process.env, {
    AWS_REGION: region,
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
    KHATASTOCK_STAGING_TABLE: table,
    KHATASTOCK_RAZORPAY_TEST_WEBHOOK_SECRET: secret,
    KHATASTOCK_RAZORPAY_TEST_ORDER_ID: fixtures.order,
    KHATASTOCK_RAZORPAY_TEST_SALE_ID: '1001'
  });
  delete require.cache[receiverPath];
  return require(receiverPath).handler;
}

async function expectEvent(handler, event, expected) {
  const received = await handler(event);
  assert.equal(received.statusCode, 200, expected + ' delivery HTTP status');
  assert.equal(JSON.parse(received.body).result, expected, 'delivery result');
  return { status: received.statusCode, result: expected };
}

async function checkReceiver(handler, capture) {
  const unauthorized = await handler({ ...capture, headers: { 'content-type': 'application/json' } });
  const unrelatedRoute = await handler({ ...capture, rawPath: '/api/orders' });
  assert.equal(unauthorized.statusCode, 401);
  assert.equal(unrelatedRoute.statusCode, 404);
  return { unsignedStatus: unauthorized.statusCode, unrelatedRouteStatus: unrelatedRoute.statusCode };
}

function makeCloud(client) {
  const send = command => client.send(command, { abortSignal: AbortSignal.timeout(30_000) });
  async function until(description, check, deadline) {
    for (;;) {
      const result = await check();
      if (result) return result;
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new Error(description + ' did not reach its expected state');
      await delay(Math.min(pollMs, remaining));
    }
  }
  async function tableStatus(table) {
    try {
      const result = await send(new DescribeTableCommand({ TableName: table }));
      return result.Table.TableStatus;
    } catch (error) {
      if (error.name !== 'ResourceNotFoundException') throw error;
    }
  }
  async function read(table) {
    const result = await send(new ScanCommand({ TableName: table, ConsistentRead: true }));
    assert.ok(!result.LastEvaluatedKey, 'expected a complete single-page rehearsal table');
    return result.Items;
  }
  return { send, until, tableStatus, read };
}

function checkRecord(items, fixtures, version) {
  assert.equal(items.length, 1, 'rehearsal item count');
  const [{ orderId, version: storedVersion, record }] = items;
  assert.equal(orderId.S, fixtures.order);
  assert.equal(Number(storedVersion.N), version);
  const expected = {
    version,
    sandboxPayment: { provider: 'razorpay', mode: 'test', providerOrderId: fixtures.order,
      paymentId: fixtures.payment, amountPaise: 10500, currency: 'INR' }
  };
  if (version === 2) expected.sandboxRefund = { refundId: fixtures.refund, paymentId: fixtures.payment,
    amountPaise: 10500, currency: 'INR' };
  assert.deepEqual(JSON.parse(record.S), expected);
  return sha256(JSON.stringify(expected));
}

async function restore(cloud, table, backupArn, sourceItems, fixtures, secret, number, run) {
  const start = performance.now();
  run.number = number;
  run.started = now();
  await cloud.send(new RestoreTableFromBackupCommand({ BackupArn: backupArn, TargetTableName: table }));
  await cloud.until('Restored table', async () => (await cloud.tableStatus(table)) === 'ACTIVE', start + targetMs);
  run.tableActive = now();
  const handler = receiver(table, fixtures, secret);
  run.receiver = await checkReceiver(handler, fixtures.capture);
  const restoredItems = await cloud.read(table);
  assert.deepEqual(restoredItems, sourceItems, 'restored table equals fenced source');
  run.recordSha256 = checkRecord(restoredItems, fixtures, 2);
  run.receiverReady = now();
  run.captureReplay = await expectEvent(handler, fixtures.capture, 'duplicate');
  assert.deepEqual(await cloud.read(table), sourceItems, 'capture replay preserved stored item');
  run.refundReplay = await expectEvent(handler, fixtures.refundEvent, 'duplicate');
  assert.deepEqual(await cloud.read(table), sourceItems, 'refund replay preserved stored item');
  run.reconciled = now();
  run.durationMs = Math.round(performance.now() - start);
  run.passed = run.durationMs <= targetMs;
  run.replaysChangedNoRecords = true;
}

function failureLabel(error) {
  return error instanceof assert.AssertionError ? error.message.split('\n')[0] : error.name;
}

async function deleteTable(cloud, table) {
  await cloud.until('Table deletion', async () => {
    const status = await cloud.tableStatus(table);
    if (!status) return true;
    if (status === 'ACTIVE') await cloud.send(new DeleteTableCommand({ TableName: table }));
    return false;
  }, performance.now() + targetMs);
}

async function main() {
  const [destination, ...extra] = process.argv.slice(2);
  if (!destination || extra.length) throw new Error('Usage: node scripts/v09-payment-recovery.js <new-report.json>');
  process.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS = 'true';
  const nonce = randomBytes(8).toString('hex');
  const name = 'khatastock-v09-payment-' + nonce;
  const source = name + '-source';
  const secret = randomBytes(32).toString('hex');
  const fixtures = payloads(nonce, secret);
  const client = new DynamoDBClient({ region, maxAttempts: 2 });
  const cloud = makeCloud(client);
  const tables = [];
  let backupArn;
  const report = {
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).trim(),
    runnerSha256: sha256(await readFile(__filename)), receiverSha256: sha256(await readFile(receiverPath)),
    node: process.version, os: os.platform() + ' ' + os.release(),
    dynamoSdk: require('@aws-sdk/client-dynamodb/package.json').version,
    region, service: 'AWS DynamoDB on-demand', receiver: 'Local invocation of the Lambda entry point',
    input: 'Synthetic signed Test Mode fixtures', targetMs, fenceMs, pollMs, runs: []
  };
  try {
    // All writes and cleanup target only names generated for this run.
    tables.push(source);
    await cloud.send(new CreateTableCommand({ TableName: source, BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [{ AttributeName: 'orderId', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'orderId', KeyType: 'HASH' }],
      Tags: [{ Key: 'Purpose', Value: 'KhataStock-v09-payment-recovery' }] }));
    await cloud.until('Source table', async () => (await cloud.tableStatus(source)) === 'ACTIVE',
      performance.now() + targetMs);
    assert.deepEqual(await cloud.read(source), []);
    const handler = receiver(source, fixtures, secret);
    report.sourceReceiver = await checkReceiver(handler, fixtures.capture);
    report.originalCapture = await expectEvent(handler, fixtures.capture, 'recorded');
    checkRecord(await cloud.read(source), fixtures, 1);
    report.originalRefund = await expectEvent(handler, fixtures.refundEvent, 'recorded');
    report.lastAcknowledgedWrite = now();
    // The source receiver has no ingress and receives no further calls. Keep
    // the record quiescent before CreateBackup to cover its timing window.
    report.writersFenced = now();
    const items = await cloud.read(source);
    report.recordSha256 = checkRecord(items, fixtures, 2);
    report.source = { items: 1, version: 2, captures: 1, refunds: 1, capturedPaise: 10500, refundedPaise: 10500 };
    console.log('Capture and refund recorded; waiting for the backup cutoff');
    await delay(fenceMs);
    report.backupRequested = now();
    const result = await cloud.send(new CreateBackupCommand({ TableName: source, BackupName: name }));
    backupArn = result.BackupDetails.BackupArn;
    report.backupCutoff = result.BackupDetails.BackupCreationDateTime.toISOString();
    await cloud.until('Backup', async () => {
      const result = await cloud.send(new DescribeBackupCommand({ BackupArn: backupArn }));
      return result.BackupDescription.BackupDetails.BackupStatus === 'AVAILABLE';
    }, performance.now() + targetMs);
    report.backupAvailable = now();
    report.simulatedFaultDetected = now();
    for (const number of [1, 2]) {
      const table = name + '-restore-' + number;
      tables.push(table);
      const run = {};
      try {
        console.log('Restoring disposable payment table ' + number);
        await restore(cloud, table, backupArn, items, fixtures, secret, number, run);
      } catch (error) {
        run.passed = false;
        run.failure = failureLabel(error);
      }
      report.runs.push(run);
      console.log(JSON.stringify(run));
    }
    assert.deepEqual(await cloud.read(source), items, 'fenced source stayed unchanged');
    report.sourceUnchanged = true;
  } catch (error) {
    report.failure = failureLabel(error);
  } finally {
    const cleanupErrors = [];
    if (backupArn) {
      try {
        await cloud.send(new DeleteBackupCommand({ BackupArn: backupArn }));
        await cloud.until('Backup deletion', async () => {
          try {
            const result = await cloud.send(new DescribeBackupCommand({ BackupArn: backupArn }));
            return result.BackupDescription.BackupDetails.BackupStatus === 'DELETED';
          } catch (error) {
            if (error.name !== 'BackupNotFoundException') throw error;
            return true;
          }
        }, performance.now() + targetMs);
      } catch (error) {
        cleanupErrors.push(error.name);
      }
    }
    await Promise.all(tables.map(async table => {
      try {
        await deleteTable(cloud, table);
      } catch (error) {
        cleanupErrors.push(error.name);
      }
    }));
    client.destroy();
    report.cleanup = cleanupErrors.length ? { passed: false, errors: cleanupErrors, resourcePrefix: name }
      : { passed: true, tablesAbsent: tables.length, backupDeleted: !!backupArn };
  }
  report.passed = !report.failure && report.runs.length === 2 && report.runs.every(run => run.passed) && report.cleanup.passed;
  await writeFile(destination, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ passed: report.passed, failure: report.failure, cleanup: report.cleanup }));
  if (!report.passed) process.exitCode = 1;
}

main().catch(error => {
  console.error('Payment recovery failed (' + (error.code || error.name) + ')');
  process.exitCode = 1;
});
