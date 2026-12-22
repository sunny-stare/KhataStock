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

## Deploy the isolated receiver

Run the following on a Node 22.14.0 HTTPS staging service from the v0.5
branch. Use one instance for a rehearsal and keep it running through capture,
refund and replay. The process builds sale 1001 from the synthetic fixture
and keeps its evidence in memory. Restarts clear the sale's payment and
refund evidence.

| Setting | Value |
|---|---|
| Install | `npm ci --omit=dev` |
| Start | `node scripts/razorpay-staging.js` |
| Health check | `GET /healthz` |
| Provider webhook | `POST /webhooks/razorpay/test` |
| Test sale | `KHATASTOCK_RAZORPAY_TEST_SALE_ID=1001` |
| Provider binding | `KHATASTOCK_RAZORPAY_TEST_ORDER_ID` with the synthetic INR order for 10500 paise |
| Provider signature | `KHATASTOCK_RAZORPAY_TEST_WEBHOOK_SECRET` matching the dedicated Test Mode webhook |
| Operator token | `KHATASTOCK_REHEARSAL_TOKEN` with an independent random 64-character hex value |

Put the secrets in the host's secret manager. Terminate HTTPS at the
hosting ingress, and forward to the receiver's configured `PORT` (default
10000). The service has no register, invoice, staff API or production
database connection. Before setting up the provider, verify the public
health check returns 204, the unsigned webhook returns 401, and register
routes return 404.

Call `GET /rehearsal/state` with the operator bearer token after each test
delivery. The receiver keeps the original signed bytes of the first accepted
capture and refund in process memory for
`POST /rehearsal/replay/capture` and `POST /rehearsal/replay/refund`.
Those routes require the same operator token and return the signature
handler's result. Check for `duplicate` and identical state after replay.
Never include tokens, signature headers or raw payloads in evidence.

If the original capture is eligible for provider replay, select just its
payment ID, the test webhook URL and `payment.captured`. If it is ineligible,
create another ₹105 Razorpay Test Mode order, restart the isolated receiver
with the new binding, and use the documented test checkout. For a fresh refund
attempt, use a separate test payment method if the previous mock-bank method
continues returning HTTP 400. Verify that a processed refund matches the new
capture and amount before counting delivery as passed. See
[Razorpay's replay guide](https://razorpay.com/docs/webhooks/replay-events?preferred-country=IN).

## Use AWS Lightsail for staging

Build `scripts/razorpay-staging.Dockerfile` from the repository root, target
Linux AMD64, and publish the image to Lightsail or an approved container
registry. Use one Nano container instance in the approved region. In the
Lightsail deployment, expose container port 10000 as HTTP, select it as the
public endpoint, and use `/healthz` as the health check. AWS supplies the
stable HTTPS endpoint. Configure the four environment settings above at
deployment time. The image builds without application data, checkout UI,
staff routes or rehearsal credentials.

See the [Lightsail deployment guide](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-container-services-deployments.html)
and [AWS pricing](https://aws.amazon.com/lightsail/pricing/) before provisioning.
Use the service as a single-replica rehearsal endpoint. A production payment
receiver needs durable state shared across instances before scaling.

## AWS ingress rehearsal evidence

On 20 December 2026, Lightsail container creation was blocked by the AWS
account quota. An API Gateway HTTP API in ap-south-1 exposed only
`POST /webhooks/razorpay/test`, using a path-restricted temporary HTTPS
upstream for the receiver. The public ingress rejected unsigned requests
and returned 404 for the register. The receiver independently verified
the signature over the original provider bytes.

Razorpay Test Mode delivered a fresh 10500-paise capture and processed
refund. A repeated refund request referenced the same refund. Both
stored signed bodies replayed as `duplicate` and the sale was identical
before and after. A disposable copy generated the credit-note specimen
using the verified payment and refund. The original invoice was unchanged.
The API Gateway URL is stable. Hosting the upstream continuously is a
v0.6 deployment task.

## Persistent receiver on AWS

The Lambda receiver uses the same Razorpay Test Mode verification and
reconciliation logic. A DynamoDB on-demand table stores the normalized
payment and refund, keyed by the configured Razorpay order. Conditional
writes preserve the record across concurrent handlers and restarts. The
table does not store signed bodies or credentials.

Build the inline function from the checkout root.

```powershell
New-Item -Path .git/lambda-build -ItemType Directory -Force
npx --yes esbuild@0.25.12 scripts/razorpay-lambda.js --bundle --platform=node --target=node22 --external:@aws-sdk/client-dynamodb --minify --outfile=.git/lambda-build/index.cjs
@'
const fs = require('node:fs');
const template = JSON.parse(fs.readFileSync('infrastructure/razorpay-staging.template.json', 'utf8'));
template.Resources.Receiver.Properties.Code.ZipFile = fs.readFileSync('.git/lambda-build/index.cjs', 'utf8');
fs.writeFileSync('.git/lambda-build/razorpay-staging.json', JSON.stringify(template));
'@ | node -
```

Submit the generated CloudFormation template in the API Gateway region.
Use the existing HTTP API ID, a synthetic provider order, and the webhook
secret as parameters. The role can read and conditionally write only the
rehearsal table and publish its logs. The stack grants invocation from
the existing API's default stage and exact POST route.

After deployment, attach the stack's `IntegrationId` to the existing route
to retain its URL. Confirm an unsigned POST returns 401 and unrelated
routes return 404 before enabling the Test Mode webhook. To verify
persistence, repeat a signed delivery after a receiver replacement and
compare the normalized DynamoDB item.
