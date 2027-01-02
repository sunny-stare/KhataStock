# KhataStock product completion plan

## Product scope

KhataStock will serve independent Indian retailers that sell at the counter,
carry Khata credit and need inventory, supplier receipts, returns, shift
closeout and invoices that reconcile. We will support one merchant per
installation, one GST configuration, and a verified single-host PostgreSQL
deployment. Start with one shop and a single till. Qualify additional tills
over a private network and a second stock location before offering that
configuration. The public demo stays synthetic.

The first supported shop profile bills in INR, uses whole-unit stock and
records cash, UPI and Khata. The device matrix will name the tested browser,
printers, paper sizes and keyboard-wedge scanners. Manual UPI remains pending
bank or provider reconciliation. Keep an external accountant workflow for
filings and any statutory document outside the approved scope. We will
publish limits for measured volumes, devices and outage behavior.

Use configurable mappings, document layouts and operating policies shared
across shops. Keep store-specific changes behind documented extension points
when they solve a recurring need. Fractional or weighed goods, additional GST
configurations, autonomous offline billing, hosted multi-tenancy, live
provider payments and statutory integrations qualify as separate capabilities
with their own requirements and acceptance evidence. Full general accounting,
payroll and manufacturing are outside this product scope.

## Current baseline

[v1.0.0](https://github.com/sunny-stare/KhataStock/releases/tag/v1.0.0) provides
the synthetic showcase and an authenticated register on loopback. It has
verified keyed checkout, stock and Khata reconciliation, saved invoice
reprints, recovery and rollback. [The synthetic cutover](results/pilot-cutover-synthetic.md)
also proved a native JSON import, pre-write fallback and recovery after a
settlement. [PR #12](https://github.com/sunny-stare/KhataStock/pull/12) carries
the README and pilot runbook and passed its checks. Live-shop acceptance,
common export onboarding, actual devices and shift closeout remain to be proved.

## Delivery order

| Stage | Build and verify | Exit evidence |
| --- | --- | --- |
| 1. Repeatable onboarding | Create a versioned CSV template and read-only import preview for products, opening physical and held stock, and customer opening credit or due. Keep native JSON for supported historical migration. Produce a line-level reject report, full totals and a proposed snapshot. Prove the approved snapshot through the existing empty-store PostgreSQL import. | Two independent fictional sources normalize to the same totals. Reject duplicates, bad money and stock rows, ambiguous customer records and opening balances that double-count history. Re-run safely. The accountant can see what will be imported and what stays in the source archive. Reconcile every imported row and the aggregate totals. |
| 2. Operable single-shop register | Add an auditable shift close and exception review for expected vs counted cash, manual UPI matched to external evidence, Khata and returns. Prioritize partial line returns, with cumulative limits and reversal of saved original figures. Support routine catalog updates, receiving and audited stock counts and corrections. Verify keyed retries, original invoice reprints and hardware. Add cash/UPI split tender only after the individual payment paths and their closeout reconcile. Document the approved invoice and credit-note workflow with the accountant. | Cashier and accountant independently reconcile a representative shift including a return, manual UPI, an interrupted response, and a reopened register. Counted stock and adjustments reconcile. Each exception is either resolved or assigned with its original receipt. Qualify the actual printer and scanner before listing them as supported. |
| 3. Repeatable installation and recovery | Package an authenticated version-pinned install and upgrade for one supported host, with distinct database permissions, private backups off the application host and actionable health alerts. Exercise a deployment rollback and a database restore after writes. Test the one-tab queue, stale account context and reboot. Run a private, timed shop-specific cutover with both fallback paths. | A maintainer can install and restore from the written instructions. No unexplained difference in opening or closing stock, Khata or receipt totals. Retain the v1 recovery and rollback targets below. A named shop operator approves reopening and an accountant approves invoice and tax scope. |
| 4. Live pilot and scope expansion | Run the first shop with one till. Then qualify two tills at one shop, and a second location under the same merchant and configuration. Test private-network deployment with TLS and staff isolation before admitting remote tills. Exercise stock transfers, duplicate submissions, cross-store access refusal, outage reconciliation and shop handoff. Add support for gaps observed in these workflows before raising the scope. | Two independent pilot shops complete at least 20 trading days each. One exercises the multi-till path. Evidence includes a real shift close, purchase receipt, return, backup restore and incident drill. The second-location claim requires a witnessed transfer and reconciliation across both locations. Zero unresolved monetary or stock discrepancies and no open issues that can corrupt records or block checkout. |
| 5. Production release and handoff | Freeze the supported configurations, package and upgrade path. Publish a synthetic demo, operator and accountant docs, device and capacity matrix, changes and limitations, and sanitized verification results. Stand up a support and incident path and agree who owns backups and escalation. Obtain independent sign-off on the exact candidate and run full main Verification. | The tested build, release and demo carry matching source evidence. An operator can onboard, close a shift, handle a failed payment or queued sale, and recover using the docs and their measured targets. Publish the approved tag only after all previous exits pass. |

Stages 1–3 can progress with synthetic inputs. Device, source-system, tax
and cutover decisions become shop approvals during the live pilot. The
[Stage 1 CSV preview](opening-import.md) covers opening balances and stock.
See the [build handoff](roadmap.md#build-handoff) for the synthetic evidence.
Add a vendor adapter after obtaining a representative fictional export or
the vendor's format specification.

## Acceptance targets

- **Accounting and stock.** Every accepted sale, settlement, return and
  transfer produces one result and reconciles in integer paise and the
  supported stock units. Retrying an acknowledged operation keeps the
  original receipt. Reprints keep billed amounts and original tax evidence.
  Close reports isolate outstanding or disputed payments from confirmed totals.
- **Recovery.** In the qualified environment, target a 15-minute planned
  restore preserving all fenced writes, a 30-minute unplanned recovery with
  a durable checkpoint at most five minutes before failure, and a five-minute
  deployment rollback. Verify whether acknowledged post-checkpoint operations
  need replay before reopening, with zero duplicate postings.
- **Capacity.** Re-run the existing 15 requests/s workload with p95 under
  500 ms for reads and 1,000 ms for writes, zero unexpected results, and
  reconciliation each time. Add a larger pilot profile starting at 5,000
  SKUs, 2,000 customer accounts and 25,000 retained orders per location.
  Exercise up to two locations and four concurrent tills. These are test
  targets. Publish only the capacity reached on the named reference host.
  Profile the store-wide write path and improve it if the larger fixtures
  miss the targets.
- **Access and operations.** Verify every supported role and store
  assignment through normal routes, protection of production exports and
  backups, alert activation and clearance, and the published device matrix.
  Keep exact candidate and environment evidence for each release milestone.
- **Completion.** Meet these targets in the published support scope and close
  any data integrity, checkout or access issues surfaced during the pilot.
  Record the final supported workflows and service boundaries, with a named
  owner for operations. Keep ongoing maintenance and separately qualified
  capabilities in the backlog.

## First implementation handoff

1. Specify required and optional CSV fields, decimal money syntax, stable
   IDs or source references, and file encoding. Keep provider and personal
   fields out of the fictional examples.
2. Build a preview that changes no app or database state. Compare record
   counts, stock and opening due and credit in paise. Surface exact file and
   row errors and block output on unresolved errors. Make the same input
   produce the same proposed records and reconciliation figures.
3. Feed the approved snapshot into the existing importer on an empty
   disposable PostgreSQL store. Verify opening entries, unchanged source
   files, a reference sale, and a rerun of the workflow on a fresh store.
4. Record the results in the [build handoff](roadmap.md#build-handoff).
   Continue through the [pilot runbook](live-shop-pilot.md) when a real shop
   operator, accountant, candidate format and test window are available.
