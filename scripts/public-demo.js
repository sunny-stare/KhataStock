const { AsyncLocalStorage } = require('node:async_hooks');
const { randomBytes } = require('node:crypto');
const { DynamoDBClient, GetItemCommand, PutItemCommand } = require('@aws-sdk/client-dynamodb');
const { version } = require('../package.json');

process.argv.push('--demo');
require('../config').shop.tagline = 'Synthetic public demo · Use fictional entries';
const { createApp } = require('../server');
const fixture = require('../fixtures/demo.json');
const sessions = new AsyncLocalStorage();
const db = new DynamoDBClient({});
const table = process.env.DEMO_TABLE;
const revision = process.env.DEMO_BUILD_REVISION;
const repository = {
  async load() {
    const id = sessions.getStore();
    const { Item } = await db.send(new GetItemCommand({
      TableName: table, Key: { id: { S: id } }, ConsistentRead: true
    }));
    return Item ? { state: JSON.parse(Item.data.S), version: Number(Item.version.N) }
      : { state: structuredClone(fixture), version: 0 };
  },
  async read() { return (await this.load()).state; },
  async transact(change) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const { state, version } = await this.load();
      const result = change(state);
      if (!result.commit) return result.value;
      const data = JSON.stringify(state);
      if (Buffer.byteLength(data) > 300000) return { status: 409, body: { error: 'Demo session is full. Start a fresh session.' } };
      try {
        await db.send(new PutItemCommand({
          TableName: table, Item: { id: { S: sessions.getStore() }, data: { S: data },
            version: { N: String(version + 1) }, expires: { N: String(Math.floor(Date.now()/1000) + 86400) } },
          ConditionExpression: version ? '#v = :old' : 'attribute_not_exists(id)',
          ...(version && { ExpressionAttributeNames: { '#v': 'version' }, ExpressionAttributeValues: { ':old': { N: String(version) } } })
        }));
        return result.value;
      } catch (error) {
        if (error.name !== 'ConditionalCheckFailedException') throw error;
      }
    }
    return { status: 409, body: { error: 'Concurrent update. Retry the request.' } };
  }
};
const express = require('express');
const app = express();
app.use((req, res, next) => sessions.run(req.get('x-demo-session'), next));
app.get('/healthz', async (req, res) => {
  try {
    await repository.load();
    res.json({ status: 'ok', version, revision });
  } catch {
    res.status(503).json({ status: 'unavailable', version, revision });
  }
});
app.use(createApp(repository, null, null));
let listener;
exports.handler = async (event) => {
  listener ??= new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
  const port = await listener;
  const cookie = (event.cookies || []).join('; ').match(/(?:^|; )__Host-demo=([a-f0-9]{64})(?:;|$)/);
  const id = cookie?.[1] || randomBytes(32).toString('hex');
  const method = event.requestContext.http.method;
  const url = 'http://127.0.0.1:' + port + event.rawPath + (event.rawQueryString ? '?' + event.rawQueryString : '');
  const response = await fetch(url, { method, redirect: 'manual', headers: {
    'x-demo-session': id, 'content-type': event.headers?.['content-type'] || 'application/json',
    ...(event.headers?.['idempotency-key'] && { 'idempotency-key': event.headers['idempotency-key'] })
  }, body: ['GET','HEAD'].includes(method) ? undefined : Buffer.from(event.body || '', event.isBase64Encoded ? 'base64' : 'utf8') });
  const headers = Object.fromEntries(['content-type','content-security-policy','x-content-type-options','location'].filter(k => response.headers.has(k)).map(k => [k,response.headers.get(k)]));
  return { statusCode: response.status, headers: {
    ...headers, 'cache-control': 'no-store', 'x-khatastock-version': version,
    ...(revision && { 'x-khatastock-revision': revision })
  },
    ...(cookie ? {} : { cookies: ['__Host-demo=' + id + '; Path=/; Secure; HttpOnly; SameSite=Strict'] }),
    body: Buffer.from(await response.arrayBuffer()).toString('base64'), isBase64Encoded: true };
};
