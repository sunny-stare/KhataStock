const { randomUUID } = require('node:crypto');
const appendAudit = require('./audit');
const inventory = require('./inventory');
const history = require('./history');
const { fingerprint } = require('./operation');
const { reply } = require('./repository-route');

const kind = 'stock_transfer';

function transferStock(source, destination, input, staff, key) {
  const { productId, destinationProductId, quantity } = input;
  const digest = fingerprint({ ...input, staffId: staff.id }, null);
  const previous = source.operations.find(entry => entry.kind === kind && entry.key === key);
  if (previous) {
    return {
      commit: false,
      value: previous.digest === digest ? previous.response :
        reply(409, { error: 'Idempotency-Key already used for a different transfer' })
    };
  }

  const outgoing = inventory.find(source.products, productId);
  const incoming = inventory.find(destination.products, destinationProductId);
  if (!outgoing?.sku || outgoing.sku !== incoming?.sku || outgoing.unit !== incoming.unit) {
    return { commit: false, value: reply(409, { error: 'Products must have the same SKU and unit at both stores' }) };
  }
  if (inventory.getSellableStock(outgoing) < quantity) {
    return { commit: false, value: reply(409, { error: 'Insufficient sellable stock at the source store' }) };
  }
  const destinationStock = Number(incoming.stock ?? 0) + quantity;
  if (!Number.isSafeInteger(destinationStock)) {
    return { commit: false, value: reply(409, { error: 'Destination stock is out of range' }) };
  }

  const id = randomUUID();
  const sourceBefore = history.current(source);
  const destinationBefore = history.current(destination);
  outgoing.stock -= quantity;
  incoming.stock = destinationStock;
  history.record(source, sourceBefore, kind, id);
  history.record(destination, destinationBefore, kind, id);
  appendAudit(source, 'STOCK_TRANSFER_OUT', 'Transfer ' + id + ' to ' + input.destinationStoreId, staff);
  appendAudit(destination, 'STOCK_TRANSFER_IN', 'Transfer ' + id + ' from ' + input.sourceStoreId, staff);
  const value = reply(201, { id, ...input, sku: outgoing.sku });
  source.operations.push({ kind, key, digest, response: value });
  return { commit: true, value };
}

module.exports = { transferStock };
