# Razorpay Test Mode payment rehearsal

KhataStock can record a signed Razorpay capture against a single synthetic
UPI sale in the in-memory demo. The binding is configured server-side.
The payment and any verified refund are visible on the sale API and cleared when the demo
process stops. The webhook is disabled unless all three test settings are
configured, and the persistent app never mounts it.

## Run the local regression

Run `node --test test/razorpay-test.test.js`. The test bills the last sellable
rice bag for ₹105. It checks the signature over the original body, reconciles
the INR capture to the configured order and checks that simultaneous and
later retries store exactly one payment. A matching processed full refund is
also recorded once. Only then can the bound UPI sale be returned. It also verifies that the remaining
demo state matches the state immediately after checkout.

## Rehearse provider delivery

1. In Razorpay Test Mode, create a provider order for 10500 paise in INR.
   Use its ID for `KHATASTOCK_RAZORPAY_TEST_ORDER_ID`.
2. Set `KHATASTOCK_RAZORPAY_TEST_SALE_ID=1001` and set a dedicated webhook
   secret in `KHATASTOCK_RAZORPAY_TEST_WEBHOOK_SECRET` through your local
   environment or ignored `.env` file. Start a fresh `npm run demo`.
3. Place one demo rice bag as a UPI sale and verify that
   `GET /api/orders/1001` shows ₹105. Keep the same demo process running.
4. On an approved staging HTTPS URL, forward only
   `POST /webhooks/razorpay/test` to the demo. Register that URL in Razorpay
   Test Mode with the same webhook secret and the `payment.captured` and
   `refund.processed` events.
5. Complete the provider's test checkout against the order from step 1.
   Check that Razorpay reports a successful webhook delivery and that
   `GET /api/orders/1001` contains a single `sandboxPayment` with the
   captured provider payment ID and `amountPaise: 10500`. Replay the
   original signed delivery against the same process and confirm that it
   returns `duplicate` and the payment record stays identical.

Follow the [Razorpay webhook testing guide](https://razorpay.com/docs/webhooks/validate-test)
and [Test Mode checkout guide](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps).
Use synthetic data and a dedicated Test Mode secret. The provider uses the
same payload format in Test and Live modes, so mode isolation depends on
which webhook secret and order ID the operator configures.

After capture reconciliation, request a full test refund for the same payment.
Razorpay supports a dedicated idempotency key for refund requests. Verify the
provider refund status, then confirm the signed `refund.processed` event
records one refund and permits one return. See the
[refund API](https://razorpay.com/docs/api/refunds/create-normal) and
[refund webhook events](https://razorpay.com/docs/webhooks/refunds).
