# KhataStock production milestones

## Build handoff

**Current baseline** — The [KhataStock v0 release](https://github.com/sunny-stare/KhataStock/releases/tag/v0)
starts from the verified [ShopLedger Phase C snapshot](https://github.com/sunny-stare/ShopLedger/tree/6ea281ad330bce2e13dba6d66e1a36bec7e9a1da).
This independent repository carries the code and synthetic fixtures.
The A–C evidence below refers to the source repository’s revisions.

**Phase A complete** — f18d010 passed a clean local clone check on Windows
with Node 22.14.0 and npm 10.9.2. Locked install, 18 tests, two fresh demo
sessions, .env startup, dashboard and export checks passed. The database
SHA-256 stayed identical. A separate run without the database also passed.

**Phase B complete** — `2c18b1874d9e365d1f196eb03d8d738b03dc51ab` passed
the locked install and all 20 tests on Windows and GitHub Actions. The
isolated CI probe failed at the deliberate assertion. Both runs uploaded
evidence, and the [baseline](results/README.md) preserves the successful
run's TAP and sanitized HTTP results. The Windows application database hash
stayed identical. Persistent JSON write recovery and multi-writer behavior
remain open for milestone 2.

**Phase C complete** — At `85bed299e41c959356bab20251d672cecffeaf05`, a clean
Windows clone passed the locked install and all 20 tests on Node 22.14.0
and npm 10.9.2. Headless Chrome 158 ran the synthetic sale from preview
through cancellation. The application database SHA-256 stayed identical.
All three screenshots were reviewed for identifying details, and both SVGs
were rendered and checked at 100% zoom. The working branch also passed
[GitHub Actions](https://github.com/sunny-stare/ShopLedger/actions/runs/48581421250).

**v0.1 implementation verified.** Commit **7537f37** builds on baseline
**84a2071**. It adds a repository contract, versioned PostgreSQL
migrations, a reconciled snapshot importer and atomic checkout. PostgreSQL
is opt-in with the database URL. JSON and the in-memory demo remain
available. See the [PostgreSQL setup and contract](postgresql.md).

- [x] **Locked setup and v0 regression suite.** Windows, Node 22.14.0,
  npm 10.9.2 and PostgreSQL 17.9 passed the locked install and all 24 tests.
- [x] **Import and reconciliation.** The disposable database matched four
  products, two customers, three orders, one settlement and one audit
  record. The reference SKU kept three on hand, two held and one sellable.
  Balances stayed ₹0 and ₹75.20. Invoice totals stayed ₹2,194.50,
  ₹2,194.50 and ₹2,195.00 with saved, reconstructed and unavailable line
  GST respectively. An import with a fractional paise rolled back.
- [x] **Concurrent checkout and rollback.** Two app instances blocked on
  the store lock, then returned HTTP 201 and 409 for the same last unit.
  The successful sale posted one ₹105 debit and left both held units
  intact. A late write failure returned HTTP 500, leaving stock, balance,
  order and invoice, audit and counters intact. A retry after removing the
  failure succeeded. Reprints matched after changing GST rules.
- [x] **CLI and startup.** The migration rerun applied zero files, fixture
  import reconciled, PostgreSQL startup and restart preserved the test
  sale, and demo startup with a database URL still used memory.

The PostgreSQL writer lock covers the whole single-store snapshot.
Track lock waits and data volume before replacing it with narrower locking.
The live data source stays on its existing configuration pending a
backup/restore rehearsal. [GitHub Actions Verification run 49607166598](https://github.com/sunny-stare/KhataStock/actions/runs/49607166598)
passed all 24 tests with zero skips on the PostgreSQL 17 service. The job
log and uploaded artifact record the synthetic import, the 201/409
last-unit race and the injected write failure followed by a successful retry.

**v0.2 verified.** The [v0.2.0 release](https://github.com/sunny-stare/KhataStock/releases/tag/v0.2.0)
records the release revision and links the automated verification.
Windows, Node 22.14.0, npm 10.9.2 and UTF-8 PostgreSQL 17.9 passed the
locked install and all 26 tests. The first local PostgreSQL rehearsal used
Windows-1252, which rejected the rupee symbol in the audit record. The
rehearsal passed after initializing a UTF-8 cluster. The
[PostgreSQL guide](postgresql.md) specifies UTF-8 for setup.

- [x] **Migration and opening figures.** A populated v0.1 database
  retained its opening balance, billed and settled paise and held stock.
- [x] **Exactly-once keyed retries.** Two tills received HTTP 201 and 409
  for the last unit. The winning key replayed the original ₹105 receipt.
  Concurrent ₹50.05 settlement retries both returned HTTP 201 and shared
  one receipt. Changing a committed request returned HTTP 409. The reprint
  survived a GST change, and the cancellation reversed the stock and debit.
- [x] **Rollback and recovery.** A late HTTP 500 rolled back an order,
  stock, Khata, audit, journal, movement and key. A rerun with the same key
  succeeded. The restored backup matched five orders, two settlements,
  six journal entries, seven stock movements and three operation keys.
  Rebuilt balances were ₹54.95 and ₹75.20, the last-unit SKU kept both held
  units, and original invoices and retry responses survived the restore.
- [x] **Browser retry.** Headless Chrome hid a committed checkout and a
  committed settlement response. The same tab recovered both receipts,
  including checkout after a reload, with one sale and one settlement.

The restore rehearsal used synthetic data. A shop cutover still requires
reconciliation of its own backup. The store-wide writer lock and retained
retry history are operational trade-offs. Track lock waits and history
size before choosing narrower locks or an archival policy.

**v0.3 started in the staff-permissions commit based on `f4e68fe`.**
The [staff permissions pilot](../README.md#staff-permissions-pilot) uses
distinct, opt-in role tokens for direct API requests. Cashiers and managers
can check out. Managers can cancel. Accountants can export. Local mode
continues to support the browser demo.

- [x] **Direct API permissions.** Synthetic HTTP tests exercised all nine
  role and action combinations, missing and invalid tokens, a client-supplied
  role header, the legacy export token and denied checkout retries. Exports
  verified that denied writes left stock, Khata and retry history intact.
  Configuration tests rejected malformed and shared credentials.

On Windows with Node 22.14.0 and npm 10.9.2, the locked install succeeded
and 22 tests passed. The PostgreSQL integration suite was skipped because
no disposable test database was configured.

**v0.3 verified.** The [staff accounts guide](../README.md#staff-accounts)
covers account provisioning, sign-in, permissions, session expiry and
credential rotation. Persistent mode requires staff accounts. The
synthetic demo can run unsigned.

- [x] **Identity and route permissions.** Direct HTTP checks covered
  every business endpoint, signed-out access, session revocation, incorrect
  credentials, the write request header, role denials and receipt replay by
  the original staff account.
- [x] **Audit attribution.** Checkout, dispatch, settlement and cancellation
  record staff ID and role with the write. A cancellation performed by a
  signed-in manager persisted across PostgreSQL repository reads.
- [x] **Browser output and workflow.** Headless Chrome 158 verified manager
  sign-in, checkout, cancellation, invoice viewing and sign-out. Catalog,
  order history and invoice views rendered literal markup from a synthetic
  product name as text.
- [x] **Inherited regression suite.** Windows, Node 22.14.0, npm 10.9.2
  and a disposable UTF-8 PostgreSQL 17.9 cluster passed the locked install
  and all 30 tests with zero skips. The application JSON database hash
  stayed identical.

Sessions are in memory and restarting revokes them. Keep the app on
loopback. Shared sessions and HTTPS deployment remain deployment-stage
work. A shop data cutover still requires its own reconciliation.

**v0.4 keyboard and mobile register.** The browser check starts a fresh in-memory
demo at each width. At 390 and 1280 CSS pixels, a keyboard user can bill the
last sellable rice bag to Demo Retail, dispatch it, record ₹50.05, verify the
₹54.95 balance and request a reprint of the original ₹105 invoice. The check
covers page overflow and checkout confirmation focus. Product quantity controls
now identify the SKU by name, promo buttons participate in tab order, and
transaction messages announce results. Wide tables scroll within the page.

- [x] Desktop and mobile Chrome runs via `node scripts/browser-register.js 1280`
  and `node scripts/browser-register.js 390`. CI runs both after the database suite.
- [x] [Desktop register](images/register-desktop.png) and [mobile register](images/register-mobile.png).
- Hardware printing, screen-reader speech and physical touch devices remain unverified.

**v0.5 in progress.** The opt-in Razorpay webhook records a captured test
payment on a single synthetic UPI sale. The focused HTTP test started from
the v0.4.0 baseline at `48df848`, checked raw-body signature verification
and reconciled simultaneous deliveries to one ₹105 payment. The test also
proved that invalid signatures, wrong order or amount, and an unrelated
capture did not change the sale. On Windows with Node 22.14.0, the suite
passed 25 tests and skipped the PostgreSQL integration test, which requires
a configured disposable database. See [the rehearsal](sandbox-payments.md).

**Razorpay rehearsal, 20 December 2026.** The Test Mode Orders API reported
one captured mock-netbanking payment for 10500 paise on the order bound to
synthetic sale 1001. A public HTTPS probe reached the webhook and received
HTTP 401 for an unsigned body. During the rehearsal the receiver did not
observe a provider-signed delivery, and its replay check returned HTTP 409
because it had no original delivery. The test webhook was disabled and the
temporary tunnel stopped.

**v0.5 implementation progress.** Managers can record full sale returns
with explicit stock disposition and receive supplier invoices. A return
preserves the original invoice, reverses a Khata debit where applicable,
and produces a draft for accountant review. PostgreSQL migration 003 adds
append-only return and supplier receipt records. The demo webhook accepts
a signed processed full refund for the bound capture and rejects mismatched
or duplicate business operations. See [operations](stock-documents.md).

Chrome at 390 and 1280 pixels exercised return, tax review and supplier
receiving after the v0.4 workflow. The in-memory HTTP tests cover both
stock dispositions, role checks, replay and the original invoice. A disposable
UTF-8 PostgreSQL 17.12 cluster passed 33 tests, including migration, concurrent
receipt and return operations, and logical backup restore. The first local
cluster used WIN1252 and rejected rupee symbols in existing audit records.
Razorpay Test Mode rejected the full simulated refund through both the
Refunds API and Dashboard with `invalid request sent`. A later retry again
returned HTTP 400. Test Mode displayed ₹102.52 current balance and ₹0
reserve against the requested ₹105 refund. Following an authorized second
synthetic capture, Razorpay processed the original 10500-paise refund.
Retrying with the same idempotency key returned the same refund. The provider
API reported exactly one processed refund and 10500 refunded paise.

**Staging receiver prepared.** The deployable receiver exposes the signed
provider webhook and token-protected state and replay checks. The register
and production data routes are absent. The focused HTTP test replays the
exact signed fixture bytes for capture and refund and checks that state stays
identical. All 34 tests passed including PostgreSQL. No staging deployment
or provider-delivered event has been verified. Configure the receiver using
[the staging setup](sandbox-payments.md#deploy-the-isolated-receiver).

**v0.5 demo verified.** An AWS API Gateway HTTP API in Mumbai exposed
only the signed Razorpay Test Mode webhook. The endpoint rejected unsigned
POSTs with 401, returned 404 for the register path, and preserved a signed
request body. Lightsail container creation had been blocked by the account
quota, so the AWS route used a temporary webhook-only receiver upstream.
The AWS ingress and an always-on receiver are separate deployment concerns.

A fresh ₹105 simulated sale delivered both `payment.captured` and
`refund.processed` through AWS. Retrying the refund request returned the
same refund ID. Replaying both original signed bodies returned `duplicate`
and left the single payment and refund unchanged at 10500 paise each.
A disposable copy of the synthetic sale used the verified records to create
the printable credit-note specimen and reproduced the original invoice
byte for byte. The specimen is for demo use only. Production issuance
and payment persistence require their own verification.

**v0.6 persistent staging in progress.** CloudFormation deployed the
`khatastock-v05-receiver` stack in Mumbai. The original AWS API Gateway
URL now invokes the Lambda receiver backed by an on-demand DynamoDB
table. Live probes returned HTTP 401 for an unsigned POST, HTTP 404 for
the register path, and HTTP 200 for a valid signed probe. A signed
capture for an unrelated order reached the DynamoDB read and returned
HTTP 409 without writing a payment. The expired tunnel is detached.
The dedicated Razorpay Test Mode webhook remains paused while the
receiver is bound to the completed rehearsal order.

The authorized fresh order attempt was rejected by Razorpay before an
order ID was returned. Updating the existing Test Mode credential's IP
allowlist restored a refund lookup, while the Orders API continued to
deny test-order reads and creation. The deployed Lambda and current order
binding were left intact. No additional checkout or refund was sent.

**v0.6 AWS payment durability verified, 21 December 2026.** On receiver
revision `bb90549`, Razorpay Test Mode order `order_UEncWYC0gX2rxJ` started
with no DynamoDB item. Razorpay captured `pay_UEnlaH3fhIGuks` for 10500
INR paise and processed the full refund `rfnd_UEnmZuvTMlhben`. A retry of
the provider refund request returned the same refund ID. The signed capture
created version 1 and the signed processed-refund event advanced it to version 2.

CloudFormation change set `durable-replay-UEncWYC0gX2rxJ` replaced
`khatastock-v05-receiver` with `khatastock-v05-receiver-replay` in Mumbai
while keeping the same DynamoDB table and API Gateway integration. The
temporary recording build encrypted the two original signed deliveries to
a local key and was removed with the old receiver. Replaying the original
bytes and signatures through the replacement returned HTTP 200 with
`duplicate` for both events. Strongly consistent reads before replacement
and after each replay showed the same version-2 item, with one 10500-paise
capture and one 10500-paise refund. Its normalized record SHA-256 was
`ccaec70142238c3d8e3474305a8a08557264709c3fedd5d1181009f535991996`.
The replacement returned 401 for unsigned POSTs and 404 for the register
API. Both focused Razorpay tests passed. The dedicated provider webhook was
returned to its paused state after the original deliveries.

**v0.6 staging deployment, rollback and recovery verified, 22 December 2026.**
A clean checkout of `bb90549` passed `npm ci` on Node 22.14.0 and
npm 10.9.2. The bundled receiver was deployed to the existing Mumbai
Test Mode stack through the `recovery-clean-bb90549` change set in 32.7 seconds.
The `recovery-bad-bb90549` change set pointed Lambda at a missing handler.
CloudWatch recorded `Runtime.HandlerNotFound` and one API Gateway 5xx
at 06:55 UTC. The smoke check's exact HTTP 502 assertion failed, so the
rehearsal used the logged runtime error and 5xx metric as failure evidence.
The `recovery-rollback-bb90549` change set restored the known-good handler
and code SHA-256 in 23.6 seconds. After rollback, the public route returned
401 for an unsigned POST, 404 for the register path and 200 with
`duplicate` for both signed rehearsal probes. The source payment item
retained its original version and checksum.

- [x] **Store recovery.** The register ran from the clean checkout against
  disposable UTF-8 PostgreSQL 17.12 databases. The logical backup restored
  into a second database with an identical snapshot and reconciliation
  report. All four SKUs matched, including two on hand, two held and zero
  sellable for the reference SKU. The ₹105 debit and ₹50.05 settlement
  rebuilt a ₹54.95 Khata balance. Invoice 1001 reprinted byte-for-byte with
  ₹5 GST and a ₹105 total. Both keyed retries returned the original
  HTTP 201 receipts, and a second backup confirmed they changed no records.
  All 35 tests passed, including the PostgreSQL suite.
- [x] **Payment recovery.** DynamoDB on-demand backup
  `01797922115095-8bcc8704` restored to
  `khatastock-recovery-bb90549-01797922115095`. Strongly consistent reads
  of both tables matched every item. The rehearsal order retained one
  ₹105 capture and one ₹105 refund at version 2. A clean-checkout receiver
  with a read-only adapter to the restored table returned `duplicate` for
  both signed fixture events. The public webhook remains on the original
  table. The backup and restored table remain available in staging.

**v0.6 staging monitoring and hosted demo verified, 22 December 2026.**
Forty signed Test Mode webhook probes returned HTTP 200 with `duplicate`
and zero errors. Client p50 and p95 were 111 ms and 3,809 ms. A controlled
HTTP 500 moved the CloudWatch staging alarm to `ALARM`. Four successful
recovery probes produced a zero-5xx datapoint and returned it to `OK`.
The public HTTPS synthetic demo completed the last-unit sale, settlement,
invoice reprint and cancellation. Its 61 measured requests had p50 of
400 ms, p95 of 477 ms, two expected conflicts and zero unexpected errors.
See the [monitoring rehearsal](results/staging-monitoring.md) for the
workloads, environment, timestamps and error rates.

**v0.6 public register verified, 22 December 2026.** Two runs against the same AWS HTTPS endpoint verified isolated fresh sessions before and after a Lambda deployment restart. Each run completed all 61 measured requests with zero unexpected errors. The checkout and settlement retries preserved their receipts, the ₹105 invoice reprinted identically, and a separate session saw the original fixture. See the [public demo and evidence](public-demo.md).

**Pre-v0.7 repository check.** GitHub resolves v0.6.0 to `1a743cb` and
retains the four source commits on PR #3. The squash merge carries their
changes on `main`. [Verification passed on main](https://github.com/sunny-stare/KhataStock/actions/runs/51035036762).
The test command now limits discovery to `test/*.test.js`, so an isolated
checkout inside an ignored rehearsal directory cannot run the suite twice.
All 35 tests passed with PostgreSQL 17.12, and the synthetic store restore
matched stock, Khata balances, receipts, and invoice bytes.

Dependabot alerts were enabled and returned no entries. GitHub secret
scanning returned no entries and push protection is enabled. The npm audit
reported zero advisories across the locked dependency tree. GitHub default
CodeQL scanning passed for Actions and JavaScript/TypeScript on `main`
and reported no alerts. [CodeQL run](https://github.com/sunny-stare/KhataStock/actions/runs/51123808271)

**v0.7 started from `6eef07c`.** Migration 004 scopes PostgreSQL records,
counters and retry keys to the store and puts existing data in `default`.
Staff account assignments select the store for checkout, reports, exports
and invoice reprints. Managers with access to both stores can transfer
sellable units between matching catalog records. The transfer commits both
stock movements, both audit entries and the retry receipt together.
See [store isolation and transfers](postgresql.md#store-isolation-and-transfers).

- [x] **Store isolation and transfers.** The offline locked install and all
  36 tests passed on Windows with Node 22.14.0, npm 10.9.2 and a disposable
  UTF-8 PostgreSQL 16.16 cluster. Two synthetic stores used the same product,
  customer and order IDs. The test proved store-scoped access and reprints,
  matched one outgoing movement to one incoming movement, preserved held
  stock, and replayed a concurrent duplicate with a single receipt. Two
  transfers in opposite directions completed, and a forced destination
  write failure rolled back both stores.

The browser register opens the account's first assigned store. The API
supports explicit store selection. Shop and tax configuration is shared.
Per-store settings and coordinated multi-store recovery still need their own
design and rehearsal before a live rollout.

- [x] **Offline checkout and conflict handling.** Chrome 159 and a disposable
  PostgreSQL 16.16 database ran `node scripts/browser-offline-checkout.js`.
  Two signed-in tills queued the same last sellable unit while disconnected.
  On reconnect, one returned HTTP 201 and the other returned HTTP 409 with
  an out-of-stock message that survived reload. The test dropped the winning
  response and reloaded the tab. The same key recovered the original ₹105
  receipt, and the database retained one stock deduction, both held units
  and one Khata debit. The other staff identity received HTTP 403 when
  attempting the same replay. The other store's snapshot stayed identical.
  All 36 tests and the 390 and 1280 pixel keyboard browser checks passed.

The [offline checkout](postgresql.md#offline-checkout) holds one order per
signed-in account and store in a tab. Staff open the register while connected
and keep the tab open until sync. Server pricing and stock at sync determine
the result.

**v0.7 release candidate verified locally.** A clean export of `5fa15d3`
passed the locked install, all 36 tests, the disconnected-till rehearsal and
both keyboard widths on Windows with Node 22.14.0, npm 10.9.2, PostgreSQL
17.12 and Chrome 159. Both offline checkout screenshots were reviewed. The
export contained no application database before or after the tests.

**v0.7 GitHub verification passed.** [PR #5](https://github.com/sunny-stare/KhataStock/pull/5)
passed [Verification on PostgreSQL 17](https://github.com/sunny-stare/KhataStock/actions/runs/51358199684),
including the locked install, offline checkout race, keyboard workflows and
isolated webhook smoke test. The run uploaded the
[register screenshots](https://github.com/sunny-stare/KhataStock/actions/runs/51358199684/artifacts/17673587202).
The tagged `v0.7.0` commit `8982ed9` also passed
[Verification on main](https://github.com/sunny-stare/KhataStock/actions/runs/51358851565).

**v0.8 demand forecast checkpoint verified.** The forecast started from
`8982ed9` (`v0.7.0`). Checkpoint commit `3c418a5` was pushed in
[PR #6](https://github.com/sunny-stare/KhataStock/pull/6) and passed
[GitHub Actions Verification on PostgreSQL 17](https://github.com/sunny-stare/KhataStock/actions/runs/51580187340).

- [x] **Demand forecast API.** A store-scoped report compares a four-week
  moving average with the previous week's booked units. A synthetic series
  spanning the year boundary scored 2 versus 4 units of mean absolute error
  over four held-out product-weeks. Each prediction used only earlier weeks.
  Tests cover unreadable dates, zero-booking weeks and insufficient history.
- [x] **Store access.** The HTTP tests reject unsigned requests and deny an
  unassigned store before reading its repository. The PostgreSQL test reads
  distinct catalog records with overlapping IDs and rejects a cross-store
  request by a single-store manager. The offline locked install and all 38
  tests passed on Windows with Node 22.14.0, npm 10.9.2 and a disposable
  PostgreSQL 16.16 cluster. No application database was created.

The [forecast API](../README.md#demand-forecast-api) counts gross booked units,
including orders later cancelled or returned. Its coverage check uses the
earliest dated order. Accuracy on representative store histories and methods
for handling stockouts and incomplete imports remain open.

**v0.8 reorder suggestions checkpoint verified.** Commit `26a36a9` in
[PR #7](https://github.com/sunny-stare/KhataStock/pull/7) passed
[GitHub Actions Verification on PostgreSQL 17](https://github.com/sunny-stare/KhataStock/actions/runs/51581963692).
The read-only
[reorder report](../README.md#reorder-suggestions-api) scales forecast units to
an explicit supplier lead time in calendar days, deducts sellable stock and
rounds a positive shortage up to whole units. A request uses one lead time
across the current store's catalog. The model assumes an even daily demand
rate and only counts stock sellable now. Supplier-specific lead times and
incoming stock remain open. The offline locked install and all 39 tests
passed on Windows with Node 22.14.0, npm 10.9.2 and disposable PostgreSQL
16.16. Tests cover held stock, fractional demand, zero-day lead time, missing
forecasts, invalid input and cross-store denial.

**v0.8 Khata ageing checkpoint verified.** Commit `7d98469` in
[PR #8](https://github.com/sunny-stare/KhataStock/pull/8) passed
[GitHub Actions Verification on PostgreSQL 17](https://github.com/sunny-stare/KhataStock/actions/runs/51593188484).
The
[Khata ageing report](../README.md#khata-ageing-api) reconciles current ledger
balances with bill-age buckets of 0–30, 31–60, 61–90 and 91+ calendar days.
Payments offset the oldest dated charges first. Balances without reliable
bill dates remain visible as unaged, and customer credits are reported
separately. Tests cover cutoff days through a year boundary and leap day.
The partial-payment regression caught reversed allocation order and passed
after the fix. The offline locked install and all 41 tests passed on Windows
with Node 22.14.0, npm 10.9.2 and disposable PostgreSQL 16.16. The HTTP checks
cover unauthenticated requests and stores with overlapping customer and bill
IDs, distinct outstanding balances, and cross-store denial.

**v0.8 read-only assistant checkpoint verified.** Implementation commit
`0b771f6` and legacy-bill regression commit `314a0d8` are in
[PR #9](https://github.com/sunny-stare/KhataStock/pull/9). The combined
revision `314a0d8` passed
[GitHub Actions Verification on PostgreSQL 17](https://github.com/sunny-stare/KhataStock/actions/runs/51822792680).
The
[assistant API](../README.md#read-only-assistant-api) answers fixed questions
about product stock, recorded bill status and current Khata ageing. Each
answer links to records from a single authorized store with a record ID and
store scope. The feature uses deterministic templates. The offline locked
install and all 42 tests passed on Windows with Node 22.14.0, npm 10.9.2 and
disposable PostgreSQL 16.16. Tests follow citations to their source, check
overlapping record IDs and reject unauthenticated, cross-store, invalid and
write requests. Forecast and reorder questions remain available through
their dedicated reports.

**v0.8 integration complete on `main`.** The checkpoint PRs merged in
dependency order, from forecast [#6](https://github.com/sunny-stare/KhataStock/pull/6)
through reorder [#7](https://github.com/sunny-stare/KhataStock/pull/7),
Khata ageing [#8](https://github.com/sunny-stare/KhataStock/pull/8) and the
read-only assistant [#9](https://github.com/sunny-stare/KhataStock/pull/9).
The combined tree at `04cd7ca` matches the verified assistant PR head.

**v0.8.0 released.** The [published v0.8.0 tag](https://github.com/sunny-stare/KhataStock/releases/tag/v0.8.0)
points to release commit `c382cbd9d5a59cb4444bc95f9ea60cb9dcf6b0b9`.
[GitHub Verification on `main`](https://github.com/sunny-stare/KhataStock/actions/runs/51825130576)
passed with PostgreSQL 17 before the tag and release were published. The run
covered the locked install, test suite, desktop and mobile keyboard flows,
offline checkout race and isolated webhook smoke test. The exact release
commit also passed all 42 local tests with Node 22.14.0, npm 10.9.2 and a
disposable PostgreSQL 16.16 database. No application database was created.

**v0.9 release candidate started.** The [review plan](v0.9-review.md)
records the proposed workload, latency and reliability thresholds,
recovery time and reconciliation targets, and independent review criteria.
The kickoff is based on handoff revision `d25cfb4`. On Windows with
Node 22.14.0 and npm 10.9.2, the locked install succeeded from the npm
cache and 34 tests passed. The PostgreSQL suite was skipped because no
disposable database URL was configured. No application database was
created.

**v0.9 load rehearsal passed, 26 December 2026.** The
[load evidence](results/v0.9-load/README.md) records the seed, runner,
raw samples and reconciliation against application revision `d25cfb4`.
Three fresh PostgreSQL 17.12 databases each completed 2,700 requests at
15 requests per second with zero unexpected errors. Read p95 ranged from
47.41 to 52.71 ms and write p95 from 139.02 to 141.55 ms. Each run
reconciled all 100 SKUs and 100 Khata accounts in the active store,
confirmed the separate store was unchanged, and passed the reference
last-unit race, keyed replays and invoice reprint. All 42 tests passed
with PostgreSQL enabled. The disposable databases were dropped.

**v0.9 register recovery passed, 26 December 2026.** The
[rehearsal report](results/v0.9-register-recovery.md) records two fresh
PostgreSQL 17.12 restores in 2.354 and 2.430 seconds at application
revision `d25cfb4`, against the 15-minute target. Both restores matched
the two fenced source stores, including the paired three-unit transfer,
physical and held stock, rebuilt Khata balances, and invoice bytes
after a GST rule change. Checkout, settlement and transfer retries
returned their original receipts without changing either store. All 42
tests passed with PostgreSQL enabled and the disposable databases were
dropped. Recovery for unplanned loss still needs a backup interval and
replication or replay coverage.

**v0.9 Test Mode payment recovery passed, 26 December 2026.** The
[rehearsal report](results/v0.9-payment-recovery.md) records two native
DynamoDB restores in Mumbai in 3 minutes 23.048 seconds and 1 minute
51.962 seconds, against the 15-minute target. Both recovered the same
version-2 item from the fenced backup, with one ₹105 capture and one
₹105 refund. The locally invoked Lambda entry point used its DynamoDB
adapter and returned HTTP 200 with `duplicate` for both signed synthetic
deliveries on each restored table. Strongly consistent reads matched
before and after replay. The three disposable tables and backup were
deleted, and all 42 regression tests passed. The drill used the receiver
entry point locally and the backup service in AWS.

**v0.9 deployment rollback passed, 27 December 2026.** The
[rollback report](results/v0.9-deployment-rollback.md) records the private
AWS Lambda staging alias returning HTTP 503 on version 2 at `d25cfb4`
and serving HTTP 200 on the previous published version at `c382cbd`
134 ms later. The full drill passed in 2.603 seconds against the
five-minute target. The original checkout and settlement keys returned
byte-identical HTTP 201 receipts, and strongly consistent reads showed
the entire session item stayed unchanged. The acknowledged sale,
dispatch and settlement survived, and the invoice reprinted identically.
The disposable infrastructure was deleted. All 42 regression tests
passed with PostgreSQL enabled.

**v0.9 independent review prepared, 28 December 2026.** The
[reviewer handoff](v0.9-review-handoff.md) identifies the tested revision,
all six rehearsal reports and the review scope. A clean archive of
`d25cfb4` passed the locked install, all 42 PostgreSQL-enabled tests,
desktop and mobile keyboard workflows and the offline till race. A
controlled-clock check confirmed staff session expiry at eight hours.
The application lockfile's npm audit reported zero advisories.

**v0.9.0-rc.1 prepared for Verification.** The
[candidate branch](https://github.com/sunny-stare/KhataStock/tree/release/v0.9-candidate)
runs the full GitHub workflow on the exact candidate SHA on push.
The candidate pull request records the run and review status.

**v0.9 candidate browser walkthrough.** The synthetic register completed
checkout, dispatch, a ₹50.05 settlement and an identical ₹105 invoice
reprint. Stock fell to zero sellable units and the Khata balance was
₹54.95. The walkthrough found a stale header badge. The register now
renders the packaged build version, and the browser workflow checks it
at both desktop and mobile widths. Verification evidence is recorded in
[PR #10](https://github.com/sunny-stare/KhataStock/pull/10).

**v0.9.0 release preparation.** The package and its lockfile identify the
final build as `0.9.0`. The earlier rehearsal reports retain their
original revisions. [PR #10](https://github.com/sunny-stare/KhataStock/pull/10)
records the independent review and evidence for the frozen release
candidate. The release assets carry the fresh raw reports so the
reviewed candidate tree stays reproducible.

The independent review found that a shared browser session could change
accounts while an older register tab still showed another store. Browser
writes, saved retries and printable document links now carry the tab's
staff and store context. The two-tab browser check confirms stale
settlement and invoice requests are refused with both stores unchanged.

**v0.9.0 released.** A separate reviewer signed off on the frozen
candidate in [PR #10](https://github.com/sunny-stare/KhataStock/pull/10).
The tag points to `40b182f` on `main`, which passed
[full Verification](https://github.com/sunny-stare/KhataStock/actions/runs/52994196362).
The [release](https://github.com/sunny-stare/KhataStock/releases/tag/v0.9.0)
includes all six exact-candidate rehearsal reports and the review record.

**v1.0 showcase started.** The [v1.0 release plan](v1-release.md) defines
the supported topology, market decisions and acceptance gates. The
[v1 public showcase](https://k4v4es2ib2.execute-api.ap-south-1.amazonaws.com/)
was first verified at `1.0.0-rc.1`. The browser walkthrough
verified SKU entry, the ₹105 sale, two held units, a ₹54.95 balance and
invoice reprint. The staged health fault cleared after 44.192 seconds
and the CloudWatch alarm returned to OK. The [preview evidence](results/v1-preview/README.md)
also records a rejected synthetic webhook log check.

The clean checkout at `21eb85b` passed all 42 tests, desktop and mobile
workflows, offline and stale-session checks, and the coordinated and
unexpected register restore drills. All 8,100 measured PostgreSQL
requests passed and the records reconciled. Test Mode payment recovery
and rollback to v0.9.0 met their targets. The [operations guide](operations.md)
records support boundaries and recovery responsibilities.

**v1.0.0 release preparation.** The package and lockfile identify the
frozen release candidate as `1.0.0`. [PR #11](https://github.com/sunny-stare/KhataStock/pull/11)
records the exact-candidate evidence and independent review. Preserve
the earlier rehearsal revisions in their reports. Confirm full
Verification on the matching `main` tree before publishing the tag.
Live-shop onboarding remains subject to the separate pilot gate.

**v1.0.0 published.** [PR #11](https://github.com/sunny-stare/KhataStock/pull/11)
records independent approval and the matching verified main tree. The
[release](https://github.com/sunny-stare/KhataStock/releases/tag/v1.0.0)
contains the evidence archive. The public showcase passed the post-publication
smoke with the v1.0.0 badge.

**Live-shop pilot prepared.** The README presents the v1.0.0 supported
environments, verified outcomes and pilot boundary. The
[pilot runbook](live-shop-pilot.md) assigns decision owners and covers
source mapping, device checks, the final write freeze, opening and fallback.
The [synthetic cutover](results/pilot-cutover-synthetic.md) reconciled a
native JSON import, reopened the legacy register before target writes, and
restored and replayed a ₹50.05 settlement after a target write. The next
independently verifiable task is to map a fictional export from the selected
shop's existing system and run it through a disposable import. The shop
owner, accountant, export format, devices and rehearsal window remain open.

**Product completion sequenced.** The [completion plan](product-completion.md)
sets the supported merchant and deployment scope and the exits from repeatable
onboarding through the production release. The next independently verifiable
build task is a read-only CSV import preview for the opening catalog, stock
and Khata, with reconciliation against an empty disposable PostgreSQL store.
Shop acceptance remains the live pilot gate.

**Stage 1 opening preview verified locally.** On the working tree based on
`cce0cfb`, the [versioned CSV templates and preview](opening-import.md)
report file and line errors, stock and integer-paise totals, and produce a
deterministic proposed snapshot. Invalid inputs withhold snapshot output.
The first PostgreSQL run exposed an incorrect sign-in URL in the rehearsal
test. After using the register's session route, a fresh Windows run with
Node 22.14.0, npm 10.9.2 and UTF-8 PostgreSQL 17.12 passed the locked install
and all 47 tests with zero skips. No persistent application JSON was written.

Both fictional inputs imported through `db:import` into fresh stores in a
disposable database. Both product records, both account records, and every
opening movement and journal entry reconciled. Each store opened with 15 physical,
2 held and 13 sellable units, ₹125.25 due, ₹50.05 in customer credit and ₹75.20
net due. Reimport into each initialized store was rejected without changes.
An authenticated ₹105 Khata sale issued an invoice, used the last sellable
rice bag and raised the first account to ₹230.25 due on both stores. The CSV
source bytes stayed identical. Exact-tree GitHub Verification remains open.

The next independently verifiable build step is the Stage 2 shift closeout
report for one till. Start with a fictional shift and reconcile expected
cash, counted cash, Khata receipts and manual UPI against external payment
evidence. Include a return and an interrupted checkout receipt. A vendor
adapter awaits a representative fictional source or format specification.
Real source mapping, devices, accountant sign-off and the shop operator's
cutover decision remain with the live pilot.

**How to resume** — For each change, record its revision or PR, checks run,
results, open risks and the next task here. If a check fails, keep the
milestone open, capture the failure and add a regression case before fixing
it. Record changes to business rules or architecture with their trade-offs.
Update the checklist and handoff together so future chats have one source
of progress. For each feature checkpoint, record the pushed commit, pull
request and passing Verification run before marking it complete. After the
milestone's features meet their exit checks, verify the release commit on
`main` and publish the milestone tag. Release tags and dependency versions
are separate.

## Release plan

Build an India-first retail platform where a shopkeeper can trace every sale,
stock movement, payment and credit balance. Keep one deployable application
while the domains mature. Each proposed release inherits earlier checks.
The labels below are planning targets, not published versions.

| Stage | Deliverable | Evidence required to advance |
|---|---|---|
| v0 · milestone 1 | Single-store POS, Khata, inventory and GST | Completed. See the release record below. |
| A · foundations · complete | Secrets, provenance, isolated demo data and locked setup | A clean clone can run the demo twice without changing application data. |
| B · verification · complete | Automated HTTP tests, CI and measured v0 baseline | The deliberately broken assertion failed CI. The corrected revision passed all 20 tests. See the [baseline](results/README.md). |
| C · presentation · complete | Accurate diagrams, walkthrough, screenshots and failure guide | The README links the demo and evidence for all 12 repository criteria. |
| v0.1 · milestone 2 | PostgreSQL migrations, repository boundary and atomic checkout | Verified locally and in CI. See the build handoff for import reconciliation, the last-unit race and rollback evidence. |
| v0.2 · milestone 2 | Journal, inventory movements, retry keys and recovery | Verified keyed replay, rebuilt stock and balances, and reconciled a restored backup. See the build handoff. |
| v0.3 · milestone 3 | Staff identity, roles, audit records and safe browser output | Verified. See the build handoff for API denials, PostgreSQL audit attribution and Chrome evidence. |
| v0.4 · milestone 3 | Accessible POS and management interface | Complete checkout, dispatch, settlement and reprint with keyboard and mobile layouts in browser CI. |
| v0.5 · milestone 3 | Verified payments, refunds, purchasing and tax documents | Verify sandbox callbacks, duplicates, returns with and without restocking, and supplier receipts. Validate applicable GST requirements before claiming support. |
| v0.6 · milestone 3 | Reproducible deployment, monitoring and public demo | Complete C. Rehearse deploy, rollback and recovery. Publish measured latency, error rates and environment. |
| v0.7 · distributed operations | Store isolation, transfers, offline queue and conflict handling | Verified locally and in GitHub Actions. See the build handoff for paired movements, disconnected-till replay and conflict evidence. |
| v0.8 · intelligence | Forecasts, ageing, reorder suggestions and read-only assistant | Released as `v0.8.0` after all four checkpoints and the combined release commit passed Verification. |
| v0.9 · release candidate | Independent security, load and recovery review | Released as [`v0.9.0`](https://github.com/sunny-stare/KhataStock/releases/tag/v0.9.0) after the independent review and exact release verification passed. |
| v1.0 · production showcase | Tagged release, version-matched demo and operations guide | [v1.0.0 published](https://github.com/sunny-stare/KhataStock/releases/tag/v1.0.0) with independent review, matching main Verification and public smoke. |
| Live-shop pilot | Shop import, device and cutover sign-off | [Synthetic rehearsal passed](results/pilot-cutover-synthetic.md). [Shop intake and private rehearsal](live-shop-pilot.md) are pending. |

**Reference sale** — Two tills request the last unit on Khata. One succeeds.
Retry the successful request, take a partial settlement, change the tax rule
and reprint. Verify a single stock deduction, one debit, one settlement,
the correct balance and the original invoice. Extend this scenario with
offline replay and role checks as those capabilities ship.

## Architecture and repository evolution

Keep the existing Express routes and CommonJS domain functions through A–C.
Move one tested workflow at a time. Create directories when they have a
working consumer. The following paths describe the target layout.

| Target | Responsibility and migration point |
|---|---|
| `apps/api`, `packages/contracts` | Versioned HTTP contracts, validation and authorization. Preserve current clients through the transition. |
| `packages/domain` | Orders, inventory, accounting, taxation, customers and payments. Keep pricing deterministic and independent of storage. |
| `packages/database`, `database/migrations`, `database/seeds` | PostgreSQL transactions, constraints, migration history and synthetic seeds. Store money in paise and preserve issued invoice details. |
| `apps/worker` | Process committed outbox events for external integrations and notifications. Deduplicate deliveries. |
| `apps/pos`, `apps/web`, `packages/ui` | Cashier and management clients with shared accessible controls. Start offline sync after server retries are safe. |
| `tests/`, `infrastructure/`, `.github/workflows/`, `docs/` | Integration, browser, load and recovery checks, deployment, CI, decision records and runbooks. Preserve test discovery during moves. |

Evaluate TypeScript, Express 5 and React in separate compatibility changes.
Introduce a cache or additional service only when a measured bottleneck
justifies its consistency and operating costs. Keep authoritative balances
and stock in the transactional store. Require a restore rehearsal before
changing the live data source.

## Repository quality checklist

**After Phase C, 10 December 2026 — 12/12 complete.** Check a box when a reviewer can verify the evidence
from a clean checkout. Record the commit or CI run next to each completed item.

### A. Reproducible demo — verified at f18d010

- [x] **10. Environment and secrets.** Blank example, ignored local files,
  bearer-only export and denial tests. Rotate any previously deployed key.
- [x] **12. License and dataset attribution.** ISC declaration traced to the
  original manifest. See [evaluation](evaluation.md) for demo terms and
  inherited data limitations.
- [x] **4. Sample dataset and evaluation.** Deterministic synthetic fixture
  and repeatable HTTP checks cover balances, GST and stock.
- [x] **3. Reproducible installation.** Reviewed lockfile, runtime pins and
  [clean setup](../README.md) verified in a fresh clone.

### B. Establish a measured baseline before changing storage — verified at 2c18b18

- [x] **7. Automated unit and integration tests.** `npm test` runs the 15
  original tests and five HTTP tests. The isolated demo covers preview,
  checkout, dispatch, settlement, cancellation, reprints and failed writes.
- [x] **8. GitHub Actions CI.** Clean installs and tests are configured for
  pull requests and pushes to the working and default branches. The
  [probe failed at the assertion](https://github.com/sunny-stare/ShopLedger/actions/runs/48578254761)
  and the [working branch passed](https://github.com/sunny-stare/ShopLedger/actions/runs/48578298389).
- [x] **5. Results and raw outputs.** The [Phase B baseline](results/README.md)
  preserves the raw TAP, sanitized HTTP results, exact revision, runtime,
  dataset checksum, commands and exit codes. CI uploads repeat runs as
  revision-labeled artifacts. The README records the separate v0 outcome.
- [x] **11. Meaningful history — complete.** Review `8f6fae1`, `ed22461`
  and `8bb9dcc` for the pricing fix, reprint preservation and v0 release.
  Keep subsequent changes focused, with validation evidence in each PR.

### C. Make the release easy to evaluate — verified at 85bed29

- [x] **2. Architecture diagram.** The [current diagram](architecture.svg)
  shows checkout snapshots, the legacy invoice fallback and the JSON write
  boundary. The [planned PostgreSQL diagram](architecture-postgresql.svg)
  is separate. Both were checked at normal zoom.
- [x] **9. Limitations and failure modes.** The [README guide](../README.md#limitations-and-recovery)
  covers interrupted writes, duplicate submissions, simultaneous writers,
  missing GST evidence, unverified UPI payments and safe demo boundaries.
- [x] **6. Screenshots.** The README shows the [synthetic checkout](images/demo-checkout.png),
  [invoice](images/demo-invoice.png) and [Khata settlement](images/demo-settlement.png)
  with captions and alt text. All three were inspected before publication.
- [x] **1. Professional README.** The [default view](https://github.com/sunny-stare/KhataStock)
  shows the shopkeeper's problem, product scope and demo. The README links
  the verified quickstart, architecture, evaluation results, limitations,
  license and dataset attribution.

### Keep the evidence current

Complete A and B before replacing JSON. C can progress alongside the migration
once synthetic data is available. For milestone 2, replay the same workflow
on PostgreSQL and publish concurrency, retry, rollback and restore results.
For milestone 3, rerun the checklist from a clean clone, include access-control
and browser checks in CI, and refresh the demo and diagrams. Track production
readiness separately from the 12 repository checks.

## 1. Reliable single-store workflows — completed in v0

On 7 December 2026, all 15 automated tests passed. An isolated Chrome and
HTTP check exercised checkout through cancellation and verified that rejected
writes left the store intact. See the [release walkthrough](../README.md).

Keep the current Express app and JSON format while establishing regression tests.
Sell the final available unit without consuming held stock. Reject excess demand
across duplicate lines. Cancel once, restore stock and reverse credit. Accept
decimal settlements from the browser, sort and filter across year boundaries,
and distinguish missing GST evidence from verified invoice figures.

**Exit check** — Run `node --test` and exercise the HTTP workflows with an
isolated store. Confirm rejected requests leave balances and stock intact.
Keep pending dispatch billed and allow customer credit from excess settlements
until the shop defines a different policy.

## 2. Transactional checkout and recovery

Move persistence behind a repository boundary. Import a copy of the JSON data
into PostgreSQL with versioned migrations. Reconcile counts, balances, held
stock and invoices before cutover. Preserve legacy GST provenance. Use integer
paise, an append-only journal, stock movements and unique operation keys.
Commit checkout, credit, stock and the invoice snapshot together.

**Exit check** — Race two tills for one unit. Exactly one sale succeeds.
Retry checkout and settlement without duplicate entries. Inject a write failure
and verify rollback. Restore a backup and reconcile against the source.

## 3. Secure, reproducible public showcase

Require staff authentication and enforce cashier, manager and accountant
permissions on the server. Replace the export key, encode browser output,
and provide synthetic demo records. Add locked installs, CI, browser tests,
health checks and redacted logs. Document setup, architecture and recovery.

**Exit check** — A clean clone runs the demo and tests using documented
commands. Verify denied actions, then demonstrate the final-unit Khata sale,
retry, partial settlement and identical invoice after a rule change. Publish
measured latency and error rates with the workload and environment.
