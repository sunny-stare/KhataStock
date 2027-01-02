# PostgreSQL setup

Use PostgreSQL 17 with a disposable database for the first rehearsal. Create
an empty UTF-8 database and set `KHATASTOCK_DATABASE_URL` in the shell or ignored
`.env` file. The account needs permission to create the `khatastock` schema and
its tables. Configure [staff accounts](../README.md#staff-accounts) before
starting the app. Run these commands from the repository root.

```sh
npm ci
npm run db:migrate
npm run db:import -- fixtures/demo.json
npm start
```

The importer takes an explicit path to a JSON snapshot. It verifies the
round trip and reports record counts, physical, held and sellable stock,
Khata balances, invoice totals and line GST provenance before committing.
The migration runner records each applied file and its SHA-256 checksum.
Repeated migration runs are safe. Import accepts one snapshot into an empty,
uninitialized store. A failed import leaves the store available for retry.

`npm start` with the URL requires the migrated and imported schema. With an
unset or empty URL, it uses the local JSON file. `npm run demo` always uses
the in-memory fixture. The CLI import summary contains account balances and
invoice amounts. Keep real import output private.

For an opening-only catalog, stock and Khata import from CSV, generate and
review the JSON snapshot with the [opening CSV preview](opening-import.md).

## Repository contract

`read()` returns a consistent snapshot in the existing domain shape.
`transact(change)` provides a private mutable snapshot to a synchronous
callback that returns `{ commit, value }`. Accepted changes persist before
the repository returns the value to the HTTP handler. Business refusals and
unexpected failures leave persisted state intact.

PostgreSQL readers use a repeatable-read snapshot. Each writer takes its
store row lock before reading its inputs, then commits updated stock, Khata,
order with pricing snapshot, audit and counters in one transaction. This
serializes mutations within a store across app instances. Transfers lock
both stores in store-ID order. Loading and comparing the entire store limits
throughput as history grows. [PostgreSQL locking](https://www.postgresql.org/docs/17/explicit-locking.html)
and [transaction isolation](https://www.postgresql.org/docs/17/transaction-iso.html)
describe the guarantees used here.

Each collection has its own table with stable record IDs where the source
has IDs. Business fields are stored in JSONB so legacy optional fields,
order line order and pricing snapshots survive import. Known monetary fields
are integers in paise at rest and convert back to rupees at the repository
boundary. PostgreSQL exposes generated columns for stock, held units,
customer balance, order total and settlement amount. Legacy orders retain
their recorded totals and their reconstructed or unavailable line-GST
status under the same rules.

## Store isolation and transfers

Stop application writers before applying migration 004. It places existing
records in `default` and scopes record IDs, counters, operation keys and
document uniqueness to the store. Existing staff accounts are assigned to
`default`. To provision another store, set `KHATASTOCK_STORE_ID` for
`npm run db:import -- <snapshot.json>` and import into the same database.
Store IDs are up to 63 characters, start with a lowercase letter or digit,
and may also contain underscores and hyphens.

Add a `storeIds` array to a staff account to grant access to those stores.
The first ID is the account's default, including in the browser register.
Signed-in API clients can select another assigned store with
`X-KhataStock-Store`. The same scope applies to the invoice URL and exports.
All stores use the same shop and tax configuration in this version.

The browser register binds requests and printable document links to the
staff ID and store shown in the tab. A signed-in browser business write
must include `X-KhataStock-Staff` and `X-KhataStock-Store`. The current
session and store assignment still determine access. A stale tab is
denied if the browser session switches accounts. Reload the tab under
the intended account before continuing. Direct API requests can select
an assigned store without sending the browser staff context.

A manager assigned to both stores can post to `/api/stock-transfers` with
the staff request and idempotency headers. Select the source with
`X-KhataStock-Store` and send a body such as
`{"destinationStoreId":"south","productId":1,"destinationProductId":15,"quantity":1}`.
Both catalog records must already exist with matching SKU and unit. A transfer
deducts sellable units and adds them to the destination immediately, without
changing held stock. The returned ID links the stock movement and audit
entry at each store. A committed retry with the same source, key, staff
account and payload returns the original HTTP 201 receipt. Changing a
committed request returns HTTP 409.

`db:backup` and `db:verify` use `KHATASTOCK_STORE_ID` as well. Pause all
writers when taking separate JSON snapshots for a multi-store backup. Restore
the stores from the same backup set so the two sides of each transfer agree.

## Checkout and settlement retries

Send an `Idempotency-Key` header with up to 128 letters, digits or characters
from `._:-` on `POST /api/orders` and `POST /api/customers/:id/settle`.
Generate a fresh key per intended operation and reuse it with the original
JSON body and customer path when retrying. JSON object property order is
irrelevant. Keys are scoped to the operation type across the store.

- A committed retry returns the original HTTP 201 and JSON, including the
  original receipt, even if the order or account changed later.
- Changing the body or customer path with a committed key returns HTTP 409.
  Invalid keys return HTTP 400. Rejected or rolled-back writes leave the key
  available for retry. Clients may omit the header for legacy submissions.
- The browser saves an unconfirmed submission in the current tab's session.
  If the form differs, it asks before retrying the original details.
  Signed-in retries are scoped to the staff account and store. If an
  earlier retry has no stored store ID, verify its result in the original
  store before clearing it and submitting a new operation.

The PostgreSQL transaction commits the response and its key with the business
records. Keys are retained with the store and included in backups. JSON mode
uses the same API within its single-process file-write limits. Resetting the
in-memory demo clears its retry history.

## Offline checkout

Start with the register open and signed in. A till can queue one checkout
in its current tab when the connection drops. The cart stays locked while
that order is queued. The register tries the same order on reconnection or
on a connected reload, and the cashier can select **Sync queued order** to
retry manually. Each attempt carries the original staff ID, store ID, and
idempotency key. The server checks the signed-in account and its current
store access before attempting the write.

Keep the tab open until sync completes. The queue is stored in tab session
storage. Opening the register from scratch requires a connection, and
closing the tab can discard its queued order. Stock, pricing, payment mode
and Khata credit are checked on the server at sync. Wait for the confirmed
order before issuing an invoice or handing over goods on the strength of
the queued checkout.

If the last unit has already sold or the server rejects the checkout for
another business reason, the till shows the rejection. Select **Review
rejected order** to return its details to the cart. A revised order is a new
submission. An interrupted response keeps the original queued request and
key so the same tab can recover a committed receipt.

Run `node scripts/browser-offline-checkout.js` with the same disposable
PostgreSQL setup as `npm test` to verify two disconnected tills, a missed
success response, and unchanged stock and Khata totals on replay.

## History and recovery

Stop application writers before upgrading from v0.1, run `npm run db:migrate`,
and verify the store before starting v0.2. Migration 002 creates opening
entries from the existing customer totals and physical and held stock. A
legacy JSON import records the same opening figures with its original
invoices and settlements. From that point, the append-only Khata journal
records billed and settled amounts in paise and stock movements record unit
changes. Cancellation records the applied reversal with its order ID.

Use an empty disposable PostgreSQL database for the restore. Keep backup
files and verification output private because they contain customer and
transaction records. The backup command creates a new file from a consistent
read and prints the reconciliation report from that same snapshot.

1. With the source URL configured, run
   `npm run db:backup -- <new-backup.json>` and save its report.
2. Point `KHATASTOCK_DATABASE_URL` at the disposable database and run
   `npm run db:migrate` and `npm run db:import -- <backup.json>`.
3. Run `npm run db:verify` and compare its output with the backup report.
   Compare orders, settlements, physical and held stock, rebuilt Khata
   balances, billed totals, and invoice GST provenance. Retry an operation
   from the synthetic backup using the original key and confirm the original
   response and unchanged counts.

The application backup covers KhataStock's data. Keep database roles, server
configuration, application configuration and secrets in the corresponding
operational backups. Apply the same application configuration when comparing
historical GST provenance.

## Repeatable verification

Set `KHATASTOCK_TEST_DATABASE_URL` to a PostgreSQL connection URL with the
ability to create a database, then run `npm test`. The suite creates and
cleans up a randomly named database. It imports synthetic historical orders
with saved, reconstructed and unavailable GST evidence, races separate
app instances for a single unit and injects a failure after the checkout
writes. It also checks keyed retries, rebuilds stock and Khata totals, and
restores a logical backup into a second database. Two additional synthetic
stores exercise access, overlapping IDs, duplicate and opposite-direction
transfers and rollback after a destination write failure. CI runs the same suite
against a PostgreSQL 17 service.

Before a live cutover, stop JSON writers, back up the source, rehearse
restoring that backup in isolation and reconcile the final imported copy
against the source. Once PostgreSQL accepts writes, the JSON copy is stale.
Recover a consistent database and reconcile any accepted transactions
before changing the live data source again.
