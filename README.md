# KhataStock

KhataStock is maintained in this standalone repository. Its v0 starts from
the verified ShopLedger A–C codebase. [Project and data attribution](docs/evaluation.md)
records its source and license.

When a shop sells on credit, the till, stock count, customer balance and
invoice all need to agree. KhataStock brings those records together for each
shop. It handles cash sales, recorded UPI payments, Khata credit, stock holds,
dispatch, cancellations, settlements and printable GST invoices.

Staff can use four store-scoped APIs in v0.8. [Demand forecasts](#demand-forecast-api)
and [reorder suggestions](#reorder-suggestions-api) help with stock planning.
[Khata ageing](#khata-ageing-api) shows current receivables, and the
[read-only assistant](#read-only-assistant-api) cites the records behind its answers.

v0.7 added store-scoped PostgreSQL records, stock transfers and a checkout queue
for signed-in tills that lose their connection. [Store setup and offline checkout](docs/postgresql.md#store-isolation-and-transfers)

[Open the v1.0 preview](https://k4v4es2ib2.execute-api.ap-south-1.amazonaws.com/) · [Run locally](#run-the-isolated-demo) · [Walk through a sale](#walk-through-a-khata-sale) · [v0.9 verification evidence](https://github.com/sunny-stare/KhataStock/releases/tag/v0.9.0) · [v1.0 release plan](docs/v1-release.md)

![KhataStock v1 checkout with one Demo rice bag on Khata, ₹5 GST and ₹105 payable](docs/images/v1-preview-checkout.png)

*The demo checkout previews a ₹105 bill for the last sellable bag of rice.
Two other bags are held for wholesale quotes.*

[Returns, supplier receipts and GST review](docs/stock-documents.md) ·
[Razorpay Test Mode rehearsal](docs/sandbox-payments.md)

## Run the isolated demo

Use Node.js 22.14.0 and npm 10.9.2. Check with `node -v` and `npm -v`. In
PowerShell, use `npm.cmd` if it blocks the npm script.

```sh
git clone https://github.com/sunny-stare/KhataStock.git
cd KhataStock
npm ci
npm test
npm run demo
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000), or use the loopback URL
printed at startup if you set `PORT`. The demo starts with four fictional
products and two fictional accounts. Stop it with Ctrl+C and restart it
to reset the fixture. No secrets or inherited records are needed.

## Walk through a Khata sale

1. In **New Order (POS)**, add one **Demo rice**. You can also enter the
   exact SKU `DEMO-01` in the catalog search and press Enter. Select **Demo Retail** under
   Customer Account, **Khata (Customer Credit)** under Payment Mode and
   **Pending Dispatch** under Fulfillment Status. Leave the coupon blank.
   Check that the preview shows ₹100 subtotal, ₹5 GST and ₹105 total.
2. Choose **Place Order & Commit Stock**. The first order is **1001**. The
   rice row now shows two physical units, both reserved. Another sale of
   the same rice should be rejected because there is no sellable stock.
3. Open **Order History**, choose **Dispatch** for order 1001, and check that
   the status becomes **Completed**. Open **Invoice** and check that the
   issued invoice still shows 5% GST, ₹5 line GST and ₹105 total. Dispatch
   leaves the original Khata charge in place.
4. Open **Customer Khata (Credit)**. In the **Demo Retail** row, choose
   **Settle**. Enter `50.05`, select **Cash** and choose **Record Payment
   Settlement**. Check for a ₹50.05 receipt and a remaining balance of ₹54.95.
5. In **Order History**, choose **Cancel** on order 1001. In the POS, check
   that three physical units are back, with two reserved. In Khata, the
   negative ₹50.05 balance represents customer credit. Cancellation
   reverses the sale while retaining the recorded settlement.

![Preview invoice 1001 for Demo Retail showing 5% line GST and a ₹105 total](docs/images/v1-preview-invoice.jpg)

*Order History reprints invoice 1001 with its saved line GST and billed total.*

![Demo Retail settlement receipt for ₹50.05 and a remaining ₹54.95 balance](docs/images/v1-preview-khata.jpg)

*The cash settlement leaves ₹54.95 due before cancellation.*

## Architecture and evidence

- [JSON architecture](docs/architecture.svg) shows the Express routes,
  checkout snapshot, legacy invoice fallback and JSON write boundary.
- [PostgreSQL setup and verification](docs/postgresql.md) covers versioned
  migrations, atomic checkout, retry keys, stock and Khata history, and backup recovery.
- [PostgreSQL roadmap diagram](docs/architecture-postgresql.svg) shows the
  intended evolution of the storage layer.
- [Evaluation and dataset attribution](docs/evaluation.md) explains the
  synthetic fixture and provides an HTTP checklist. [Phase B results](docs/results/README.md)
  contain the exact tested revision, runtime and raw outputs.
- [Build roadmap and 12-point checklist](docs/roadmap.md#repository-quality-checklist)
  track the repository evidence. The [v0 release](https://github.com/sunny-stare/KhataStock/releases/tag/v0)
  is the starting point for development here. [ISC license](LICENSE) covers the code
  and synthetic fixture as described in the attribution.

Checkout applies coupon discounts before GST and stores the resulting line
breakdown. Historical orders without a valid snapshot keep their billed
totals and label or omit reconstructed line GST. Business dates use Kolkata
time.

## Limitations and recovery

Use `npm run demo` on loopback with the built-in fictional records for
screenshots, testing and evaluation. Keep real orders, credentials and the
inherited database out of demos and artifacts. Provider confirmation has
been exercised in Razorpay Test Mode. [Operations guide](docs/operations.md)

| Failure | What you may see | Impact | Recovery |
|---|---|---|---|
| Interrupted JSON write | A write returns an error, the next read fails, or a sale is missing after restart. | The file may be incomplete, and the final operation may be missing or uncertain. | Stop writes. Preserve the affected file and the latest known-good backup. Validate the backup in a separate copy, reconcile receipts, inventory and Khata, then restore the verified copy before reopening. |
| Unconfirmed checkout or settlement | A timeout or server error hides the result. | The original request may have committed. | Retry from the same browser tab to reuse the saved request and key. For an API client, resend the original request with its original key. Check Order History or Khata before retrying if the key was lost. |
| Simultaneous JSON writers | Orders or stock updates disappear across processes, or two tills appear to sell the same last unit. | A later full-file rewrite can overwrite another process's updates. | Stop all writers, preserve the current file, and reconcile orders, stock and payments against receipts and backups. Resume with a single process after reconciliation. |
| Missing line GST evidence | A legacy invoice labels line GST as reconstructed or shows dashes. | Original line GST cannot be verified from the saved order. Recorded billed totals are preserved. | Obtain the original invoice or accounting record and flag the order for accountant review. Keep the stored totals and provenance intact. |
| Unverified UPI payment | A sale shows UPI or a receipt shows UPI with no provider confirmation. | The ledger records the chosen channel, while receipt of funds remains unverified. | Cross-check the official bank or payment-provider record before dispatch or reconciliation. If the confirmation is absent, keep the payment unresolved. |

### Persistent mode and exports

The app binds to loopback. Existing environment variables take precedence
over values in the local environment file. The local initializer creates an
empty JSON store and leaves an existing file intact. With a PostgreSQL URL,
the app uses the migrated and imported PostgreSQL store. Configure shop
details in config.js before issuing invoices. Keep local JSON mode to one
process and back up persistent records before migration. [PostgreSQL setup](docs/postgresql.md)

### Staff accounts

Persistent mode requires `KHATASTOCK_STAFF_ACCOUNTS` before startup. Each
account has a stable ID, a role and the SHA-256 hash of an individual access
key. Provision a random key for each staff member. This command prints a
key to give the staff member privately and a record for the configuration
array. Replace `staff-id` and `manager` as needed.

```sh
node -e "const c = require('node:crypto'); const key = c.randomBytes(32).toString('hex'); console.log(key); console.log(JSON.stringify({id: process.argv[1], role: process.argv[2], keyHash: c.createHash('sha256').update(key).digest('hex')}))" staff-id manager
```

Set `KHATASTOCK_STAFF_ACCOUNTS` to a JSON array of the records in the shell
or ignored `.env` file. IDs use lowercase letters, digits, dots, underscores
or hyphens and start with a letter or digit. Staff sign in from the register.
Restart after removing an account, changing its role or rotating its key.
Restart clears all sessions. The browser uses an HttpOnly, SameSite=Strict
cookie for up to eight hours. Keep this release on loopback. Sessions belong
to the running process.

| Action | Cashier | Manager | Accountant |
|---|:---:|:---:|:---:|
| View catalog, orders, Khata, reports and invoices | Allow | Allow | Allow |
| Checkout, dispatch and record settlement | Allow | Allow | Deny |
| Cancel | Deny | Allow | Deny |
| Full export | Deny | Deny | Allow |

Direct API clients sign in with `POST /api/staff/session`, JSON
`{"id":"staff-id","key":"<access key>"}` and `X-KhataStock-Request: 1`.
Keep the returned cookie and send the same header on subsequent POST
requests. Sign out with `POST /api/staff/sign-out`. Accountants can retrieve
`GET /api/admin/export` with their session cookie. Keep keys and exports
out of logs and commits.

Checkout, dispatch, cancellation and settlement record the staff ID and
role with the business write. Keyed receipts can be replayed by the same
staff account. Before upgrading, resolve pending pre-v0.3 checkout and
settlement receipts in Order History or Khata.

The synthetic demo starts unsigned when the staff account setting is blank.
The v0.3 pilot bearer tokens and `KHATASTOCK_EXPORT_TOKEN` are available for
synthetic demo API checks.

### Demand forecast API

Call `GET /api/reports/demand-forecast` with the staff session cookie. Send
`X-KhataStock-Store` to choose an assigned store. Otherwise the API uses the
account's first assigned store. Cashiers, managers and accountants can read
the report.

`weekStart` is the start of the current Monday–Sunday shop week in India.
Each catalog product's `forecastUnits` is its average across the four prior
complete weeks. The measure is gross units booked at checkout, including
orders later cancelled or returned. Weeks without bookings count as zero.
Forecasts require eight complete weeks of apparent store history, estimated
from the earliest dated order. Products with no bookings in that window
return `null`. Stockouts and gaps in imported records can make booked volume
understate demand.

`evaluation` reports mean absolute error in units per product-week over four
held-out weeks. Each prediction uses only the weeks before its target week.
The comparison forecasts the previous week's booked quantity. A product
enters the comparison when it has bookings before the first held-out week.
Errors are `null` when there are no eligible observations.

### Reorder suggestions API

Call `GET /api/reports/reorder-suggestions?leadTimeDays=7` with the same staff
session and store selection as the forecast. Supply the supplier's lead time
as a whole number of calendar days. `0` represents same-day supply. The lead
time applies to every product in the response.

For each product, the report scales its weekly forecast by lead time divided
by seven to get `leadTimeDemandUnits`. It subtracts current sellable stock,
which excludes held units, then rounds the shortfall up to get
`suggestedOrderUnits`. Zero means current stock covers projected demand.
Both fields are `null` when the product has no forecast or the projection
exceeds JavaScript's safe integer range. The report uses an even daily demand
rate and considers currently sellable units. It makes no purchasing writes.

### Khata ageing API

Call `GET /api/reports/khata-ageing` with a staff session and the same store
selection as the forecast API. The report uses the current shop date in
India and returns account and store totals in integer paise.

Open receivables are grouped by days since the bill date, inclusive at both
ends of each bucket. The buckets are **0–30**, **31–60**, **61–90**, and
**91+** days. A Khata bill counts when booked, including pending dispatch.
Cancelled and fully returned bills are excluded. Age measures elapsed time
from billing. The ledger has no invoice due dates or bill-level payment links.

The report applies pooled settlements and opening credit to the oldest
dated charges first. Positive opening balances and ledger amounts without a
reliable bill date go into `unaged`, which payments cover after dated charges.
When visible bills exceed the billed ledger total, the entire outstanding
balance is unaged. Excess payments appear separately as `creditPaise` for
that customer. The report reconciles to current Khata balances and does not
reconstruct historical balances or write payment allocations.

### Read-only assistant API

Call `GET /api/assistant` with a staff session and select an assigned store
using `X-KhataStock-Store`. The report accepts one `question` and one positive
record ID. Cashiers, managers and accountants can ask these questions.

| `question` | Required ID | Answer |
|---|---|---|
| `sellable-stock` | `productId` | On-hand, held and sellable units for the product |
| `bill-status` | `orderId` | Recorded order status, saved total in paise and bill date |
| `khata-ageing` | `customerId` | Current Khata balance, receivable, credit and ageing buckets in paise |

For example, `GET /api/assistant?question=sellable-stock&productId=1` returns
an `answer`, structured `facts` and `citations`. Each citation gives its
`type`, `recordId`, `path` and `storeId`. To verify one, read its path using
the same session and send the citation's `storeId` in `X-KhataStock-Store`.
For a list or report, match the stated record ID. Product and customer IDs
can overlap across stores.

Answers use fixed templates and one snapshot of the selected store. An
unsupported question or parameter returns `400`, a missing record in the
selected store returns `404`, and an unassigned store returns `403`.
