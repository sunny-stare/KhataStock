const express = require('express');
const { requireRole } = require('../lib/staff-access');
const { staffStores } = require('../lib/staff-sessions');
const { validStoreId } = require('../lib/store-id');
const { validKey } = require('../lib/operation');
const { transferStock } = require('../lib/stock-transfers');

const router = express.Router();

router.post('/stock-transfers', requireRole('manager'), async (req, res, next) => {
  if (!req.repository.transactWith) return res.sendStatus(404);
  const { destinationStoreId, productId, destinationProductId, quantity } = req.body ?? {};
  const key = req.get('Idempotency-Key');
  if (!validStoreId(destinationStoreId) || destinationStoreId === req.storeId ||
      ![productId, destinationProductId, quantity].every(value => Number.isSafeInteger(value) && value > 0) ||
      !key || !validKey.test(key)) {
    return res.status(400).json({ error: 'Specify a different destination store, both product IDs, a positive whole quantity and an Idempotency-Key' });
  }
  if (!req.staff || !staffStores(req.staff).includes(destinationStoreId)) {
    return res.status(403).json({ error: 'Destination store access forbidden' });
  }
  const input = { sourceStoreId: req.storeId, destinationStoreId, productId, destinationProductId, quantity };
  try {
    const response = await req.repository.transactWith(destinationStoreId, (source, destination) =>
      transferStock(source, destination, input, req.staff, key));
    res.status(response.status).json(response.body);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
