const { sandboxSettings, receiveSandboxEvent } = require('../lib/razorpay-sandbox');

function rehearsalRepository(settings, storage) {
  return {
    async transact(change) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const previous = await storage.get(settings.providerOrderId);
        const { version = 0, sandboxPayment, sandboxRefund } = previous ?? {};
        const sale = {
          id: settings.saleId, total: 105, paymentMode: 'upi', status: 'completed',
          sandboxPayment, sandboxRefund
        };
        const { commit, value } = change({ orders: [sale] });
        if (!commit) return value;
        const next = { version: version + 1, sandboxPayment: sale.sandboxPayment, sandboxRefund: sale.sandboxRefund };
        if (await storage.put(settings.providerOrderId, version, next)) return value;
      }
      return { status: 503, body: { error: 'Concurrent event update. Retry delivery.' } };
    }
  };
}

function response(statusCode, body) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify(body)
  };
}

function createHandler(env, storage) {
  const settings = sandboxSettings(env);
  if (!settings || settings.saleId !== 1001) throw new Error('Configure the synthetic sale 1001 and Razorpay Test Mode webhook');
  const repository = rehearsalRepository(settings, storage);
  return async function (event) {
    if (event.requestContext?.http?.method !== 'POST' || event.rawPath !== '/webhooks/razorpay/test') {
      return response(404, { error: 'Not found' });
    }
    const headers = event.headers ?? {};
    if (!/^application\/json(?:\s*;|$)/i.test(headers['content-type'] || '') ||
        (headers['content-encoding'] && headers['content-encoding'] !== 'identity')) {
      return response(415, { error: 'Expected uncompressed application/json' });
    }
    const body = Buffer.from(event.body || '', event.isBase64Encoded ? 'base64' : 'utf8');
    if (body.length > 32768) return response(413, { error: 'Webhook body exceeds 32 KiB' });
    try {
      const result = await receiveSandboxEvent(repository, settings, body, headers['x-razorpay-signature'] || '');
      return response(result.status, result.body);
    } catch {
      // The provider can retry a failed persistence operation.
      return response(503, { error: 'Could not persist webhook result' });
    }
  };
}

function dynamoStorage(table) {
  const { DynamoDBClient, GetItemCommand, PutItemCommand } = require('@aws-sdk/client-dynamodb');
  const client = new DynamoDBClient({ maxAttempts: 2 });
  return {
    async get(orderId) {
      const { Item } = await client.send(new GetItemCommand({
        TableName: table, Key: { orderId: { S: orderId } }, ConsistentRead: true
      }));
      if (!Item) return;
      return { ...JSON.parse(Item.record.S), version: Number(Item.version.N) };
    },
    async put(orderId, version, record) {
      try {
        await client.send(new PutItemCommand({
          TableName: table,
          Item: { orderId: { S: orderId }, version: { N: String(record.version) }, record: { S: JSON.stringify(record) } },
          ConditionExpression: version === 0 ? 'attribute_not_exists(orderId)' : '#version = :expected',
          ...(version !== 0 && {
            ExpressionAttributeNames: { '#version': 'version' },
            ExpressionAttributeValues: { ':expected': { N: String(version) } }
          })
        }));
        return true;
      } catch (error) {
        if (error.name === 'ConditionalCheckFailedException') return false;
        throw error;
      }
    }
  };
}

let run;
exports.handler = (event) => {
  run ??= createHandler(process.env, dynamoStorage(process.env.KHATASTOCK_STAGING_TABLE));
  return run(event);
};
exports.createHandler = createHandler;
