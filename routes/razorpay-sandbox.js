const express = require('express');
const { sandboxSettings, receiveSandboxEvent } = require('../lib/razorpay-sandbox');

function mountSandboxWebhook(app, settings, onRecorded) {
  app.post('/webhooks/razorpay/test', express.raw({ type: 'application/json', limit: '32kb', inflate: false }),
    async function (req, res, next) {
      if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Expected application/json' });
      const signature = req.get('X-Razorpay-Signature') || '';
      try {
        const { status, body } = await receiveSandboxEvent(req.app.locals.repository, settings, req.body, signature);
        if (body.result === 'recorded') onRecorded?.(body, req.body, signature);
        res.status(status).json(body);
      } catch (error) {
        next(error);
      }
    });
}

module.exports = { sandboxSettings, mountSandboxWebhook, receiveSandboxEvent };
