# PostgreSQL v0.1

Use PostgreSQL 17 with a disposable database for the first rehearsal. Create
an empty database and set `KHATASTOCK_DATABASE_URL` in the shell or ignored
`.env` file. The account needs permission to create the `khatastock` schema and
its tables. Run these commands from the repository root.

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

## Repeatable verification

Set `KHATASTOCK_TEST_DATABASE_URL` to a PostgreSQL connection URL with the
ability to create a database, then run `npm test`. The suite creates and
cleans up a randomly named database. It imports synthetic historical orders
with saved, reconstructed and unavailable GST evidence, races separate
app instances for a single unit and injects a failure after the checkout
writes. CI runs the same suite against a PostgreSQL 17 service.

Before a live cutover, stop JSON writers, back up the source, rehearse
restoring that backup in isolation and reconcile the final imported copy
against the source. Once PostgreSQL accepts writes, the JSON copy is stale.
Recover a consistent database and reconcile any accepted transactions
before changing the live data source again. Durable retry keys, append-only
journals and the PostgreSQL backup/restore rehearsal are v0.2 work.
