const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { readFile, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { CloudFormationClient, CreateStackCommand, DescribeStacksCommand, DeleteStackCommand } = require('@aws-sdk/client-cloudformation');
const { DynamoDBClient, GetItemCommand } = require('@aws-sdk/client-dynamodb');
const {
  LambdaClient, CreateFunctionCommand, GetFunctionConfigurationCommand, UpdateFunctionCodeCommand, PublishVersionCommand,
  CreateAliasCommand, UpdateAliasCommand, GetAliasCommand, InvokeCommand, DeleteFunctionCommand
} = require('@aws-sdk/client-lambda');
const history = require('../lib/history');

const region = 'ap-south-1';
const alias = 'staging';
const targetMs = 5 * 60_000;
const provisionLimitMs = 8 * 60_000;
const now = () => new Date().toISOString();
const hash = (bytes, encoding = 'hex') => createHash('sha256').update(bytes).digest(encoding);
const send = (client, command) => client.send(command, { abortSignal: AbortSignal.timeout(30_000) });
const checkout = { items: [{ id: 1, qty: 1 }], customerId: 1, paymentMode: 'khata', status: 'pending' };
const settlement = { amount: '50.05', mode: 'cash' };
const keys = { checkout: 'v09-rollback-checkout', settlement: 'v09-rollback-settlement' };

async function poll(label, check, deadline, interval = 2000) {
  for (;;) {
    const result = await check();
    if (result) return result;
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error(label + ' timed out');
    await delay(Math.min(interval, remaining));
  }
}

async function loadArtifact(directory, name, healthy) {
  const bytes = await readFile(path.join(directory, name + '.zip'));
  const manifest = JSON.parse(await readFile(path.join(directory, name, 'rollback-build.json'), 'utf8'));
  assert.match(manifest.revision, /^[a-f0-9]{40}$/);
  assert.equal(manifest.healthy, healthy);
  return { bytes, revision: manifest.revision, lambdaCodeSha256: hash(bytes, 'base64') };
}

async function describeStack(client, id) {
  try {
    const { Stacks } = await send(client, new DescribeStacksCommand({ StackName: id }));
    return Stacks[0];
  } catch (error) {
    if (error.name !== 'ValidationError' || !error.message.includes('does not exist')) throw error;
  }
}

async function createBaseline(lambda, functionName, outputs, artifact) {
  const roleDeadline = performance.now() + 60_000;
  const result = await poll('Lambda role propagation', async () => {
    try {
      return await send(lambda, new CreateFunctionCommand({
        FunctionName: functionName, Runtime: 'nodejs22.x', Handler: 'rollback-entry.handler',
        Role: outputs.FunctionRole, MemorySize: 256, Timeout: 15, Code: { ZipFile: artifact.bytes },
        Environment: { Variables: { DEMO_TABLE: outputs.Table } }, Publish: true
      }));
    } catch (error) {
      if (error.name !== 'InvalidParameterValueException' || !error.message.includes('cannot be assumed')) throw error;
    }
  }, roleDeadline);
  assert.equal(result.CodeSha256, artifact.lambdaCodeSha256);
  const version = result.Version;
  await waitForCode(lambda, functionName, version, artifact.lambdaCodeSha256);
  return version;
}

async function waitForCode(lambda, functionName, qualifier, digest) {
  return poll('Lambda activation', async () => {
    const status = await send(lambda, new GetFunctionConfigurationCommand({ FunctionName: functionName, Qualifier: qualifier }));
    if (status.State === 'Failed' || status.LastUpdateStatus === 'Failed') {
      throw new Error('Lambda activation failed');
    }
    return status.State === 'Active' && status.LastUpdateStatus !== 'InProgress' && status.CodeSha256 === digest && status;
  }, performance.now() + provisionLimitMs);
}

async function publishCandidate(lambda, functionName, artifact) {
  await send(lambda, new UpdateFunctionCodeCommand({ FunctionName: functionName, ZipFile: artifact.bytes }));
  await waitForCode(lambda, functionName, '$LATEST', artifact.lambdaCodeSha256);
  const version = await send(lambda, new PublishVersionCommand({
    FunctionName: functionName, CodeSha256: artifact.lambdaCodeSha256, Description: 'Controlled health failure'
  }));
  assert.equal(version.CodeSha256, artifact.lambdaCodeSha256);
  await waitForCode(lambda, functionName, version.Version, artifact.lambdaCodeSha256);
  return version.Version;
}

function register(lambda, functionName) {
  let cookie;
  async function call(route, { body, key } = {}) {
    const event = {
      rawPath: route, requestContext: { http: { method: body === undefined ? 'GET' : 'POST' } },
      cookies: cookie ? [cookie] : [], headers: {
        'content-type': 'application/json', ...(key && { 'idempotency-key': key })
      },
      ...(body !== undefined && { body: JSON.stringify(body) })
    };
    const invocation = await send(lambda, new InvokeCommand({
      FunctionName: functionName, Qualifier: alias, Payload: Buffer.from(JSON.stringify(event))
    }));
    assert.equal(invocation.StatusCode, 200, 'Lambda invoke status');
    assert.equal(invocation.FunctionError, undefined, 'Lambda runtime error');
    const response = JSON.parse(Buffer.from(invocation.Payload).toString());
    if (!cookie && response.cookies?.length) cookie = response.cookies[0].split(';')[0];
    return {
      version: invocation.ExecutedVersion, revision: response.headers['x-khatastock-revision'], status: response.statusCode,
      raw: Buffer.from(response.body, response.isBase64Encoded ? 'base64' : 'utf8')
    };
  }
  return { call, sessionId: () => cookie?.split('=')[1] };
}

function verifyResponse(response, build, status, label) {
  assert.equal(response.version, build.version, label + ' executed version');
  assert.equal(response.revision, build.revision, label + ' build revision');
  assert.equal(response.status, status, label + ' application status');
  return response;
}

async function readItem(dynamo, table, sessionId) {
  assert.match(sessionId, /^[a-f0-9]{64}$/);
  const { Item } = await send(dynamo, new GetItemCommand({
    TableName: table, Key: { id: { S: sessionId } }, ConsistentRead: true
  }));
  assert.ok(Item, 'persisted register session');
  return Item;
}

function verifyState(item) {
  const state = JSON.parse(item.data.S);
  const rebuilt = history.verify(state);
  assert.equal(item.version.N, '3');
  assert.deepEqual(state.orders.map(order => [order.id, order.status]), [[1001, 'completed']]);
  assert.deepEqual(state.settlements.map(row => [row.id, row.amount]), [[501, 50.05]]);
  assert.deepEqual(state.operations.map(operation => operation.key), [keys.checkout, keys.settlement]);
  assert.deepEqual(rebuilt.stock[0], { id: 1, onHand: 2, held: 2, sellable: 0 });
  assert.deepEqual(rebuilt.accounts[0], { id: 1, balancePaise: 5495 });
  return { itemVersion: Number(item.version.N), orders: 1, ordersCompleted: 1, settlements: 1,
    stock: rebuilt.stock[0], balancePaise: rebuilt.accounts[0].balancePaise, operationKeys: keys,
    stateSha256: hash(item.data.S) };
}

async function originalOperations(call, build) {
  const request = async (route, status, options) => verifyResponse(await call(route, options), build, status, route).raw;
  const health = await request('/healthz', 200);
  assert.equal(JSON.parse(health).status, 'ok');
  const sale = await request('/api/orders', 201, { body: checkout, key: keys.checkout });
  assert.deepEqual([JSON.parse(sale).id, JSON.parse(sale).total, JSON.parse(sale).tax], [1001, 105, 5]);
  const dispatch = await request('/api/orders/1001/dispatch', 200, { body: {} });
  assert.equal(JSON.parse(dispatch).status, 'completed');
  const payment = await request('/api/customers/1/settle', 201, { body: settlement, key: keys.settlement });
  const lastAcknowledgedWrite = now();
  assert.deepEqual([JSON.parse(payment).settlement.id, JSON.parse(payment).settlement.amount], [501, 50.05]);
  const invoice = await request('/orders/1001/invoice', 200);
  return { sale, payment, invoice, lastAcknowledgedWrite };
}

async function verifyReplays(call, build, original, readState, before) {
  async function replay(route, body, key, expected) {
    const response = verifyResponse(await call(route, { body, key }), build, 201, 'replay ' + key);
    assert.deepEqual(response.raw, expected, 'original receipt ' + key);
    assert.deepEqual(await readState(), before, 'persisted item after ' + key);
    return { key, status: response.status, receiptSha256: hash(response.raw) };
  }
  const checkoutReplay = await replay('/api/orders', checkout, keys.checkout, original.sale);
  const settlementReplay = await replay('/api/customers/1/settle', settlement, keys.settlement, original.payment);
  const order = JSON.parse(verifyResponse(await call('/api/orders/1001'), build, 200, 'order smoke').raw);
  assert.equal(order.status, 'completed');
  const products = JSON.parse(verifyResponse(await call('/api/products'), build, 200, 'catalog smoke').raw);
  const product = products.find(row => row.id === 1);
  assert.deepEqual([product.stock, product.reserved, product.sellable], [2, 2, 0]);
  const accounts = JSON.parse(verifyResponse(await call('/api/customers'), build, 200, 'Khata smoke').raw);
  assert.equal(accounts.customers.find(row => row.id === 1).balance, 54.95);
  const invoice = verifyResponse(await call('/orders/1001/invoice'), build, 200, 'invoice smoke').raw;
  assert.deepEqual(invoice, original.invoice);
  assert.deepEqual(await readState(), before, 'persisted item after all smoke checks');
  return { checkoutReplay, settlementReplay, stateUnchanged: true, invoiceSha256: hash(invoice),
    orderStatus: order.status, stock: [2, 2, 0], balancePaise: 5495 };
}

async function exercise(lambda, dynamo, functionName, table, previous, candidate, report) {
  const session = register(lambda, functionName);
  const original = await originalOperations(session.call, previous);
  const readState = () => readItem(dynamo, table, session.sessionId());
  const before = await readState();
  report.before = { ...verifyState(before), lastAcknowledgedWrite: original.lastAcknowledgedWrite,
    invoiceSha256: hash(original.invoice), checkoutReceiptSha256: hash(original.sale), settlementReceiptSha256: hash(original.payment) };

  const moved = await send(lambda, new UpdateAliasCommand({
    FunctionName: functionName, Name: alias, FunctionVersion: candidate.version
  }));
  report.faultDeployment = now();
  const failure = await poll('Candidate alias propagation', async () => {
    const response = await session.call('/healthz');
    return response.version === candidate.version && response;
  }, performance.now() + targetMs, 250);
  const clock = performance.now();
  report.faultDetected = now();
  verifyResponse(failure, candidate, 503, 'candidate health check');
  assert.equal(JSON.parse(failure.raw).status, 'unavailable');
  report.failedHealth = { version: failure.version, revision: failure.revision, status: failure.status };
  console.log('Candidate returned 503; rolling back the staging alias');

  report.rollbackStarted = now();
  await send(lambda, new UpdateAliasCommand({
    FunctionName: functionName, Name: alias, FunctionVersion: previous.version, RevisionId: moved.RevisionId
  }));
  const deadline = clock + targetMs;
  const health = await poll('Previous revision health check', async () => {
    const response = await session.call('/healthz');
    return response.version === previous.version && response.status === 200 && response;
  }, deadline, 250);
  report.serviceReady = now();
  report.healthRecoveryMs = Math.round(performance.now() - clock);
  verifyResponse(health, previous, 200, 'rolled-back health check');
  assert.equal(JSON.parse(health.raw).status, 'ok');
  const route = await send(lambda, new GetAliasCommand({ FunctionName: functionName, Name: alias }));
  assert.equal(route.FunctionVersion, previous.version);
  const code = await send(lambda, new GetFunctionConfigurationCommand({ FunctionName: functionName, Qualifier: previous.version }));
  assert.equal(code.CodeSha256, previous.lambdaCodeSha256);
  report.serving = { version: health.version, revision: health.revision, status: health.status,
    aliasVersion: route.FunctionVersion, lambdaCodeSha256: code.CodeSha256 };
  report.reconciliation = await verifyReplays(session.call, previous, original, readState, before);
  report.reconciled = now();
  report.totalRecoveryMs = Math.round(performance.now() - clock);
  report.gatePassed = report.totalRecoveryMs <= targetMs;
}

async function cleanup(cloud, lambda, functionName, stackId, functionAttempted) {
  if (functionAttempted) {
    try {
      await send(lambda, new DeleteFunctionCommand({ FunctionName: functionName }));
    } catch (error) {
      if (error.name !== 'ResourceNotFoundException') throw error;
    }
    await poll('Lambda deletion', async () => {
      try {
        await send(lambda, new GetFunctionConfigurationCommand({ FunctionName: functionName }));
        return false;
      } catch (error) {
        if (error.name !== 'ResourceNotFoundException') throw error;
        return true;
      }
    }, performance.now() + provisionLimitMs);
  }
  if (stackId) {
    await send(cloud, new DeleteStackCommand({ StackName: stackId }));
    await poll('Stack deletion', async () => {
      const stack = await describeStack(cloud, stackId);
      if (stack?.StackStatus === 'DELETE_FAILED') throw new Error('CloudFormation stack deletion failed');
      return !stack || stack.StackStatus === 'DELETE_COMPLETE';
    }, performance.now() + provisionLimitMs);
  }
}

async function main() {
  const [directory, output, ...extra] = process.argv.slice(2);
  if (!directory || !output || extra.length) throw new Error('Usage: node scripts/v09-deployment-rollback.js <build-directory> <new-report.json>');
  const previous = await loadArtifact(directory, 'previous', true);
  const candidate = await loadArtifact(directory, 'candidate', false);
  assert.notEqual(previous.revision, candidate.revision, 'build revisions must differ');
  const templatePath = path.join(__dirname, '../infrastructure/v09-rollback.json');
  const template = await readFile(templatePath, 'utf8');
  await writeFile(output, '', { flag: 'wx' });
  process.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS = 'true';
  const options = { region, maxAttempts: 2 };
  const cloud = new CloudFormationClient(options);
  const lambda = new LambdaClient(options);
  const dynamo = new DynamoDBClient(options);
  const functionName = 'khatastock-v09-rollback-' + randomBytes(8).toString('hex');
  const report = { region, targetMs, transport: 'IAM-authenticated AWS Lambda invocation through staging alias',
    node: process.version, os: os.platform() + ' ' + os.release(), runtime: 'nodejs22.x',
    runnerSha256: hash(await readFile(__filename)), templateSha256: hash(template) };
  let stackId;
  let functionAttempted = false;
  try {
    const created = await send(cloud, new CreateStackCommand({
      StackName: functionName, TemplateBody: template, Capabilities: ['CAPABILITY_IAM'],
      Tags: [{ Key: 'Purpose', Value: 'KhataStock-v09-deployment-rollback' }]
    }));
    stackId = created.StackId;
    console.log('Provisioning disposable Lambda role and session table');
    const stack = await poll('Stack creation', async () => {
      const entry = await describeStack(cloud, stackId);
      if (!entry || entry.StackStatus.startsWith('ROLLBACK') || entry.StackStatus.endsWith('FAILED')) {
        throw new Error('CloudFormation stack creation failed');
      }
      return entry.StackStatus === 'CREATE_COMPLETE' && entry;
    }, performance.now() + provisionLimitMs);
    const outputs = Object.fromEntries(stack.Outputs.map(row => [row.OutputKey, row.OutputValue]));
    functionAttempted = true;
    previous.version = await createBaseline(lambda, functionName, outputs, previous);
    await send(lambda, new CreateAliasCommand({ FunctionName: functionName, Name: alias, FunctionVersion: previous.version }));
    candidate.version = await publishCandidate(lambda, functionName, candidate);
    assert.notEqual(candidate.version, previous.version);
    for (const [label, build] of Object.entries({ previous, candidate })) {
      report[label] = { revision: build.revision, version: build.version, lambdaCodeSha256: build.lambdaCodeSha256 };
    }
    console.log('Both versions published; recording the reference checkout and settlement');
    await exercise(lambda, dynamo, functionName, outputs.Table, previous, candidate, report);
  } catch (error) {
    report.failure = error.name === 'Error' || error instanceof assert.AssertionError
      ? error.message.split('\n')[0] : error.name;
  } finally {
    try {
      await cleanup(cloud, lambda, functionName, stackId, functionAttempted);
      report.cleanup = { passed: true, functionDeleted: functionAttempted, stackDeleted: !!stackId };
    } catch (error) {
      report.cleanup = { passed: false, error: error.name, resourceName: functionName };
    }
    for (const client of [cloud, lambda, dynamo]) client.destroy();
  }
  report.passed = report.gatePassed === true && !report.failure && report.cleanup.passed;
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed, healthRecoveryMs: report.healthRecoveryMs,
    totalRecoveryMs: report.totalRecoveryMs, failure: report.failure, cleanup: report.cleanup }));
  if (!report.passed) process.exitCode = 1;
}

main().catch(error => {
  console.error('Deployment rollback drill failed (' + (error.code || error.name) + ')');
  process.exitCode = 1;
});
