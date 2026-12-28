# v0.9 PostgreSQL load rehearsal

The rehearsal applies the [predeclared v0.9 targets](../../v0.9-review.md)
to the application at `d25cfb4cb990318b5654e7fc210017540f1f0f0f`.
The application, configuration, migrations and dependency lockfile match
the v0.8.0 release. The workload runner and seed generator are identified
by their SHA-256 digests in each run report.

## Reproduce the run

The measured environment was Windows x64 build 26300 on an AMD Ryzen 7
6800H with 16 logical processors and about 15.2 GiB of RAM. Node 22.14.0
ran the client and a single Express instance in one process. The local
PostgreSQL 17.12 server used a UTF-8 cluster with the C locale,
`shared_buffers=64MB` and `max_connections=30`. The client, app and
database communicated over loopback. The PostgreSQL binaries came from
`@embedded-postgres/windows-x64@17.12.0-beta.19`. The app used the locked
dependencies installed from the local npm cache with npm 10.9.2 and
`npm ci --offline --no-audit`.

Set `KHATASTOCK_TEST_DATABASE_URL` to a disposable local PostgreSQL 17
server. Run `node scripts/v09-load.js <new-results-directory>` from
the repository root. Each run restores the same seed in a fresh migrated
database and creates four independent staff sessions. The runner drops
each database after its run.

Each store starts with 100 products, 100 customers, 1,000 orders and 250
settlements. The history spans 90 days through 25 December 2026. The
report identifies the input and checksum separately for each store.
After 450 warm-up reads, the runner schedules 2,160 reads and 540 writes
over 180 seconds. The write workload includes 108 requests of each
type: checkout, settlement, checkout retry, settlement retry and
dispatch. Latency includes queueing from the scheduled start through
receipt of the complete response.

## Measured results

All three runs passed. Each completed all 2,700 measured requests with
zero unexpected statuses, 5xx responses, timeouts or dropped requests.
Latency values are nearest-rank percentiles in milliseconds. The
predeclared p95 limits were 500 ms for reads and 1,000 ms for writes.

| Run | UTC measured window on 26 December 2026 | Read p50 / p95 / p99 | Write p50 / p95 / p99 | Evidence |
| --- | --- | ---: | ---: | --- |
| 1 | 22:37:35.205–22:40:35.279 | 36.81 / 47.41 / 52.50 | 109.10 / 141.55 / 174.20 | [Report](run-1.json) · [Raw samples](run-1.jsonl.gz) |
| 2 | 22:41:07.612–22:44:07.670 | 36.90 / 48.44 / 54.93 | 110.01 / 139.19 / 164.17 | [Report](run-2.json) · [Raw samples](run-2.jsonl.gz) |
| 3 | 22:44:39.854–22:47:39.924 | 39.38 / 52.71 / 59.41 | 110.74 / 139.02 / 163.87 | [Report](run-3.json) · [Raw samples](run-3.jsonl.gz) |

Recomputing the metrics from the saved files confirmed all scheduled slots,
the 80/20 mix, status counts, percentiles and the per-record reconciliation
reported by the runner. The measurement covers this local synthetic setup.

## Reconciliation

Each run added 108 orders, dispatched all 108, and added 108 settlements.
The 216 keyed retries returned their original receipts. The store finished
with 1,108 orders, 358 settlements and 216 stored keys. The comparison
store's complete snapshot matched its original snapshot.

| Active-store inventory | Before | After | Change |
| --- | ---: | ---: | ---: |
| Physical units | 8,903 | 8,795 | −108 |
| Held units | 200 | 200 | 0 |
| Sellable units | 8,703 | 8,595 | −108 |

Each of the 100 stock records and 100 customer accounts matched the
expected changes from acknowledged receipts. New sales billed ₹11,340.00
and settlements applied ₹5,405.40, taking the sum of Khata balances from
₹39,987.50 to ₹45,922.10. The rebuild matched persisted balances and stock
using 1,066 journal entries and 1,208 stock movements.

The last-unit race ran separately after each measured window. It returned
one HTTP 201 and one HTTP 409, and both keyed replays returned their
original HTTP 201 receipts. The ₹105 invoice contained ₹5 GST and
reprinted byte for byte after the GST rule changed. The reference SKU
ended with two physical units, two held units and zero sellable units.
The single ₹50.05 settlement left a ₹54.95 balance.

After the rehearsal, `npm test --silent` passed all 42 tests against
the same disposable PostgreSQL server with zero skips. A database
catalog check confirmed that every rehearsal database had been dropped.
The server was stopped and no application JSON database was created.
