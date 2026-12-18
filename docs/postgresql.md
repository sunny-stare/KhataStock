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

## Repository contract

`read()` returns a consistent snapshot in the existing domain shape.
`transact(change)` provides a private mutable snapshot to a synchronous
callback that returns `{ commit, value }`. Accepted changes persist before
the repository returns the value to the HTTP handler. Business refusals and
unexpected failures leave persisted state intact.

PostgreSQL readers use a repeatable-read snapshot. Every writer takes the
same store row lock before reading its inputs, then commits the updated
stock, Khata, order with pricing snapshot, audit and counters in one
transaction. This serializes mutations across app instances. It keeps the
existing domain functions and avoids lock ordering between checkout,
settlement and cancellation. Loading and comparing the entire store limits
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

The PostgreSQL transaction commits the response and its key with the business
records. Keys are retained with the store and included in backups. JSON mode
uses the same API within its single-process file-write limits. Resetting the
in-memory demo clears its retry history.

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
restores a logical backup into a second database. CI runs the same suite
against a PostgreSQL 17 service.

Before a live cutover, stop JSON writers, back up the source, rehearse
restoring that backup in isolation and reconcile the final imported copy
against the source. Once PostgreSQL accepts writes, the JSON copy is stale.
Recover a consistent database and reconcile any accepted transactions
before changing the live data source again.
