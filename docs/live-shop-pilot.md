# Live-shop pilot and cutover rehearsal

The pilot starts with one shop, one Chrome register on loopback and one
PostgreSQL 17 database. v1.0.0 supplies the baseline. A cashier, shop operator
and accountant participate in the rehearsal. One person may cover multiple
roles if the shop delegates them explicitly.

## Shop intake

| Input | What we need before a shop-specific rehearsal |
| --- | --- |
| Shop and people | Shop alias and city, named go/no-go owner, cashier and accountant, and a way for the shop to reach them during the window. |
| Current records | Current billing and ledger systems, export formats, approximate record counts, and a blank template or fictional sample for products, opening stock, held quantities, customers, arrears, invoices and settlements. Identify which system is authoritative for each. |
| Equipment and operation | Register OS and browser, printer model and paper size, scanner model if in use, planned payment channels, and expected checkout rate. |
| Timing | Preferred after-hours window, the last acceptable time to reopen, and the manual or existing register fallback the shop can operate during an outage. |
| Tax and backups | The accountant's accepted invoice and GST scope, the shop's private backup location and operators, and approved recovery and loss targets. |

Send the intake summary and fictional examples through the normal project
channel. Arrange private access with the shop before reviewing any real
export. Keep customer data, secret keys, database URLs, screenshots of real
records and full verification output in the shop's private storage.

## Owners and sign-off

| Owner | Responsibility |
| --- | --- |
| Cutover lead | Prepare the import mapping and frozen build, run the rehearsal, capture the timeline and comparison checks, and recommend go or no-go. |
| Shop operator | Own the source freeze, the business fallback, and the decision to open or reopen tills. Confirm that no register continues writing to the former source. |
| Cashier | Run the device and payment workflow, record till totals, and identify pending syncs and unconfirmed receipts. |
| Accountant | Check opening balances, historical invoices and retained GST evidence, customer receivables and credits, and the closing tally against the source. |

The cutover lead and shop operator agree on the cutoff and the decision
deadline before starting. The shop operator authorizes switching live traffic
after the cashier, accountant and cutover lead complete the relevant checks.

## Rehearse with the shop's shape of data

1. Map a fictional sample before handling a real export. The native import
   accepts a KhataStock JSON snapshot into an empty store. If the source
   produces CSV, spreadsheets or another vendor format, document and test
   that mapping first. Use the [opening CSV preview](opening-import.md) for a
   cutoff catalog, stock and Khata opening. Check duplicate SKUs and records,
   missing tax evidence, unmatched payments, and whether imported balances
   already include historical invoices and settlements. Record which fields
   stay in a read-only archive.
2. Compare the source to target by SKU, customer and invoice, then by
   aggregate counts and totals. Check physical, held and sellable units,
   billed and settled paise, opening balances, receivables and customer
   credits separately. Compare invoice identifiers, gross and GST amounts,
   line GST provenance, and the identifiers of pending orders. Reconcile
   every difference before opening writes. Preserve original values when
   historical tax evidence is missing and have the accountant accept its
   treatment.
3. Rehearse on a disposable copy. Test cashier, manager and accountant
   accounts. Run a sale, dispatch, partial settlement, invoice reprint and
   closeout. Verify that retries reuse the original receipt. Use the actual
   printer, paper and scanner if those are part of the pilot. Check offline
   recovery only with an already-open signed-in test tab and confirm that
   a queued order is displayed as provisional until acknowledged.
4. Rehearse both fallback paths below. Prove an independent backup restore
   on the intended host and document who can access it during an outage.
   Use the v1 targets of 15 minutes for a planned restore with all fenced
   transactions preserved, 30 minutes for unplanned recovery and at most
   five minutes of data since a durable checkpoint. The shop must verify
   its own schedule, recovery window and reopening target before using
   those figures operationally. [Recovery operations](operations.md#recover-and-reopen)

## Cutover sequence

| Phase | Expected evidence | Stop condition |
| --- | --- | --- |
| Before freeze | Approved rehearsal, tagged application, confirmed device scope, private backups and tested restore, baseline counts, last receipt IDs and decision deadline. | Owner, accountant, restore or fallback unavailable. |
| Freeze and export | Close the tills, resolve offline queues and unconfirmed receipts, stop source writes, capture cutoff time and last acknowledged receipt, and take and hash the final export. Keep the source accessible for read-only verification. | Unresolved receipt or open source writer. |
| Import and compare | Import to the prepared empty target. Compare the final source and target in private. Record comparison results, invoice sample status, stock and Khata totals, and whom each result was verified by. | Unexplained difference, missing required record, or decision deadline missed. |
| Pre-open check | Start the authenticated loopback register. Verify sign-in, roles, catalog and ledger. For a historical import, reprint an existing invoice. For an opening-only import, verify the archived invoice in the source and use the reference invoice from the disposable rehearsal for the print check. Any write test goes to the disposable rehearsal target. | Authentication, printing or signed-off scope fails. |
| Open one till | Operator records go/no-go and opens one till. Record the first accepted sale, cash or UPI evidence as applicable, and the checkpoint containing it. At end of shift, compare till cash, confirmed UPI, order and settlement receipts, stock and Khata. | Unconfirmed acknowledgement, unexplained difference, or missed backup checkpoint. |

### Fallback before the first live target write

Stop the target and confirm it accepted no business writes. Check the source
against the cutoff totals and last receipt. Reopen only the old register
after the shop operator authorizes the change. Maintain one writer system.

### Recovery after the first live target write

Freeze writes and retain both systems and the latest checkpoint. The source
copy is now stale. Record the acknowledged and uncertain target receipts
since the cutoff, including queued requests and their keys where available.
Restore and reconcile PostgreSQL in isolation, then replay only verified
missing transactions with the original keys when applicable. Compare the
receipt, stock and Khata before reopening. If the shop chooses a manual or
old-register contingency, the operator and accountant first agree how to
carry each accepted target transaction into that record exactly once. They
also establish which register or ledger will be authoritative and record
the new cutoff.

## Record the result

Keep a private rehearsal record with the shop alias, build revision,
source and target formats, cutoff and recovery UTC times, counts and
reconciliation deltas, unresolved receipts, device results, and each owner's
go/no-go decision. Record when the old system stopped being authoritative
and who owns the first shift closeout. Share a sanitized summary with the
project.

The repository [synthetic rehearsal evidence](results/pilot-cutover-synthetic.md)
exercises the native import, two fallback paths, and receipt reconciliation
using v1.0.0. A shop-specific cutover remains gated on the intake, its source
format, its device and invoice checks, and an approved window.
