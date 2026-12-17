# KhataStock v0.2

KhataStock is maintained in this standalone repository. Its v0 starts from
the verified ShopLedger A–C codebase. [Project and data attribution](docs/evaluation.md)
records its source and license.

When a shop sells on credit, the till, stock count, customer balance and
invoice all need to agree. KhataStock brings those records together for one
shop. It handles cash sales, recorded UPI payments, Khata credit, stock holds,
dispatch, cancellations, settlements and printable GST invoices.

[Run the demo](#run-the-isolated-demo) · [Walk through a sale](#walk-through-a-khata-sale) · [See the verification results](docs/results/README.md)

![KhataStock checkout with one Demo rice bag on Khata, ₹5 GST and ₹105 payable](docs/images/demo-checkout.png)

*The demo checkout previews a ₹105 bill for the last sellable bag of rice.
Two other bags are held for wholesale quotes.*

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

1. In **New Order (POS)**, add one **Demo rice**. Select **Demo Retail** under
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

![Invoice 1001 for Demo Retail showing 5% line GST and a ₹105 total](docs/images/demo-invoice.png)

*Order History reprints invoice 1001 with its saved line GST and billed total.*

![Demo Retail settlement receipt for ₹50.05 cash and a remaining ₹54.95 balance](docs/images/demo-settlement.png)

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
inherited database out of demos and artifacts. Individual staff accounts
and payment-provider confirmation are planned.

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

With staff permissions inactive, export requires a separate local token.
Generate a fresh token with at least 32 random bytes and set
`KHATASTOCK_EXPORT_TOKEN` outside
Git. Restart and send the token only in the `Authorization: Bearer <token>`
header on `GET /api/admin/export`. Retire any previously deployed embedded
key and rotate affected credentials. Keep exported records and tokens out of
logs, screenshots and commits.

### Staff permissions pilot

Set any of `KHATASTOCK_CASHIER_TOKEN`, `KHATASTOCK_MANAGER_TOKEN` and
`KHATASTOCK_ACCOUNTANT_TOKEN` outside Git and restart. Generate a distinct
hex token from 32 random bytes for each configured role. A role with a blank
token has no credentials in this mode. Send the selected role's token in the
`Authorization: Bearer <token>` header.

| Direct API action | Cashier | Manager | Accountant |
|---|:---:|:---:|:---:|
| Checkout · `POST /api/orders` | Allow | Allow | Deny |
| Cancel · `POST /api/orders/:id/cancel` | Deny | Allow | Deny |
| Full export · `GET /api/admin/export` | Deny | Deny | Allow |

In staff mode, missing or invalid credentials receive HTTP 401 and valid
credentials outside the permission matrix receive HTTP 403. Only the
accountant credential authorizes export in staff mode. The pilot covers
these three routes. Other endpoints still rely on loopback access. Use
staff mode with a direct API client. The browser demo uses local mode with
all three staff token settings blank.
