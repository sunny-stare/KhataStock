# KhataStock operations guide

## Choose the supported environment

| Environment | Use | Data and limits |
| --- | --- | --- |
| Public showcase | Demonstrate checkout, stock, Khata settlement and invoice reprint | Synthetic sessions only. The same browser session keeps its demo records. A new session starts from the fixture. |
| Local evaluation | Run `npm run demo` with a clean checkout | Synthetic memory store. Restart to reset it. |
| Authenticated register | Run one instance on loopback with PostgreSQL 17 and configured staff accounts | Use a disposable database until the [live-shop pilot gate](v1-release.md#live-shop-pilot-gate) is signed off. Export and reconciliation output contain store records. |
| Payment rehearsal | Use the isolated Test Mode receiver | Keep the provider sandbox separate from the register and public demo. [Sandbox guide](sandbox-payments.md) |

```mermaid
flowchart LR
  Visitor[Public browser] --> Gateway[HTTPS demo API]
  Gateway --> Demo[Synthetic register Lambda]
  Demo --> Sessions[(Demo session table)]
  Staff[Staff browser] --> Register[Loopback register]
  Register --> Ledger[(PostgreSQL store records)]
  Sandbox[Test Mode webhook] --> Receiver[Isolated receiver]
  Receiver --> TestRecords[(Test payment records)]
```

## Deploy and verify

The release maintainer packages the exact Git revision, checks the
deployed version and revision, and records the smoke result with the
release. Follow the [public demo runbook](public-demo.md) for HTTPS
deployment. For the authenticated register, use the [PostgreSQL
setup](postgresql.md), migrate and import into a disposable database,
and configure distinct accounts for cashier, manager and accountant.
Use the signed-in browser checks in GitHub Verification to exercise
the till race and stale-tab refusal.

## Monitor and respond

The staging maintainer checks the synthetic demo's `/healthz` result,
version, release SHA and CloudWatch server-error alarm after deploy.
Check for HTTP 5xx, unexpected authorization errors, missing receipt
replays and stock or Khata mismatches. For an acknowledged write with
an uncertain screen response, keep the original request and operation
key. Check the order history or settlement receipts before resubmitting.
An offline checkout is provisional until sync returns its receipt.

Keep health and incident notes to UTC times, build IDs, statuses and
sanitized checks. Inspect a synthetic webhook log sample before signing
off on redaction. Restrict access to backup files and never copy store
snapshots, tokens or payment payloads into release artifacts.

The preview server-error alarm evaluates one-minute HTTP 5xx counts.
Rehearse it on the isolated preview before presenting that deployment.
Record the healthy build, temporarily point only the preview function's
readiness path at an unavailable synthetic table, and make a single
`/healthz` check. Restore the known template and the original table
configuration immediately. Verify the revision and HTTP 200, then record
the alarm's `OK → ALARM → OK` history. [Preview evidence](results/v1-preview/README.md#restart-and-monitoring)

## Recover and reopen

1. Stop writes when the data or deployment is in doubt. Record the last
   acknowledged transactions, the time the failure was observed, and
   the most recent durable recovery checkpoint for each store.
2. For a deployment failure, route synthetic traffic back to the
   previous verified artifact and check its revision. Keep the session
   table attached. Replay the original checkout and settlement keys and
   compare their receipts, stock and Khata. The [rollback rehearsal](results/v0.9-deployment-rollback.md)
   demonstrates recovery through an immutable Lambda version.
   For the v1 rollback drill, fetch the `v0.9.0` tag or use its verified
   commit `40b182f0963ae1dfc746e7a49e3a25d41a702149`. Run
   `scripts/build-v09-rollback.ps1 -OutputDirectory node_modules/.v1-rollback -PreviousRevision v0.9.0`
   with the candidate checked out and substitute the commit if the tag
   is unavailable locally. The rollback runner compares the
   deployed code digests and submitted receipts.
3. For store data recovery, follow the [PostgreSQL restore runbook](postgresql.md#history-and-recovery).
   Use one coordinated set for both ends of a transfer. Compare counts,
   physical and held stock, balances, invoices and retry keys before
   authorizing writes. Keep the affected source and backup separate.
4. Compare checkout and payment acknowledgements after the restore point
   with the restored records before reopening. Reconcile any missing
   receipt with the operator. Record elapsed time to service readiness
   and the interval of committed writes that could not be recovered.

### Rehearse loss after a checkpoint

Set `KHATASTOCK_TEST_DATABASE_URL` to a disposable local PostgreSQL 17
server that permits creating databases. Run from a clean checkout:

```text
node scripts/v09-register-recovery.js coordinated.json
node scripts/v09-register-recovery.js unexpected.json --unexpected-loss
```

The unexpected-loss drill takes a coordinated two-store backup, resumes
writes long enough to record a synthetic ₹25 settlement, then removes
its own disposable source database. It restores the earlier checkpoint,
checks that the later receipt is missing, and reconciles the settlement
once with the original key. It measures the pre-fault data window and
elapsed recovery time. GitHub Verification runs both drills and uploads
only their sanitized reports. A shop needs a configured, independently
stored backup or replay schedule to meet any data-loss target during
actual operations.

For a live pilot, the shop operator owns the backup schedule, credentials
and reopening decision. The release maintainer owns the synthetic
deployment, build evidence and rollback runbook. A live pilot needs
explicit incident and escalation contacts before onboarding.
