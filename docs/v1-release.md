# KhataStock v1.0 release plan

## Release decision

Ship a production-grade showcase for independent Indian retailers that sell
over the counter and carry customer credit. Provide a public synthetic demo
and a reproducible, authenticated PostgreSQL register on loopback. The
reference environment is one application instance, PostgreSQL 17, Chrome,
two tills and two synthetic stores under one shop configuration. The
[v0.9.0 release](https://github.com/sunny-stare/KhataStock/releases/tag/v0.9.0)
is the verified baseline. A live-shop pilot is a separate acceptance gate
with its own data, operating owner and cutover rehearsal.

The product promise is traceability. A shopkeeper can follow one sale
through stock, credit, partial payment, and the original invoice. A
cashier can recover a missed response without a second sale. A manager
can restore the records and prove they reconcile.

The [public showcase](https://k4v4es2ib2.execute-api.ap-south-1.amazonaws.com/)
began at `1.0.0-rc.1`. Its walkthrough, restart, monitoring and
clean-checkout rehearsals are recorded in the
[preview evidence](results/v1-preview/README.md). The exact v1.0.0 release
evidence and independent sign-off are recorded separately through
[PR #11](https://github.com/sunny-stare/KhataStock/pull/11).

## Market decisions

Current Indian POS product documentation emphasizes rapid counter billing,
stock updated from the sale, barcode input and printing. Zoho also
advertises offline sync and multi-location management. SIDBI's surveyed
services and trading firms reported substantial use of digital inventory
and GST e-invoicing. These are category signals. They establish what
evaluators may expect to see in a walkthrough. [myBillBook counter billing](https://mybillbook.in/s/features/pos-billing/) · [Zoho POS](https://www.zoho.com/en-in/pos/retail/pricing.html) · [SIDBI MSME survey](https://www.sidbi.in/uploads/publicationreport/SIDBI_Annual_MSME_Report_2025_26_Final.pdf#page=19)

| Decision | v1.0 scope |
| --- | --- |
| Make checkout quick to demonstrate | Search or enter an exact SKU, add an item by keyboard, and issue a browser-printable invoice. A keyboard-wedge scanner can use the exact-SKU path. Physical scanner and printer support requires device testing before any compatibility claim. |
| Put Khata in the reference sale | Show the sale, a partial settlement, ageing, and a cited stock answer. Customer messaging and payment collection integrations are later work. [Khatabook ledger features](https://khatabook.com/en/) |
| Show the limits of offline checkout | Demonstrate one queued checkout per already-open tab. Show an explicit conflict for the losing till and the same receipt on the successful till's replay. |
| Publish the supported payment and tax scope | Document manual payment recording, saved GST invoice figures and Razorpay Test Mode verification. Live provider payment processing and statutory integration require their own acceptance evidence. |
| Keep intelligence read-only | Show ageing, reorder and assistant API responses with synthetic records. Forecast accuracy on representative store history remains an evaluation task. |

## Release gates

| Gate | Pass criteria | Evidence |
| --- | --- | --- |
| Public showcase | Deploy the reviewed build to a synthetic-only HTTPS endpoint. Its badge and build SHA identify the release. A fresh session starts with untouched stock and credit. The public reference workflow and restart pass with zero unexpected HTTP failures. | Deployment identity, request results, version-matched screenshots and a short walkthrough. |
| Clean-checkout register | From a fresh archive, install locked dependencies and use disposable PostgreSQL. Signed-in cashier, manager and accountant paths pass. Two tills race for the last unit, recover the winning receipt, dispatch, settle ₹50.05, then reprint the original ₹105 invoice after a tax change. The stale tab and the second store stay isolated. | Scripted browser and HTTP results, fixture checksum, stock and Khata reconciliation, and clean-environment commands. |
| Documented operations | A maintainer can package, deploy, monitor, roll back and restore the supported topology using the runbook. Verify activation and clearance of a deployment health alert, redaction on a synthetic webhook, and safe handling of backup contents. | Commands, UTC timings, alert transitions, and a sanitized log review. |
| Recovery and load | Keep the v0.9 load gates of 15 requests per second, 500 ms read p95, 1,000 ms write p95 and zero unexpected errors. Planned register and payment restoration must meet 15 minutes and preserve all records through the fenced cutoff. Rollback must meet five minutes and preserve acknowledged receipts. For simulated unplanned loss, set a 30-minute recovery target and allow at most five minutes of pre-failure committed data to be missing, with the loss window measured from a durable backup or replay checkpoint. | Exact-candidate load samples, two coordinated restore reports, an unexpected-loss drill and reconciled stock, Khata, invoice and transfer history. |
| Release | Record the reviewer, exact candidate SHA and disposition of all findings. Verify the matching tree on `main`, publish the tag and release with the evidence bundle, then smoke-test the public release artifact. | Independent release record, passing GitHub Verification, immutable tag and version-matched public check. |

## Live-shop pilot gate

A shop pilot requires a named operator, a recorded backup and restore
schedule, a successful data import and reconciliation for that shop, an
accountant-approved invoice and tax scope, validated devices, and a
tested fallback at cutover. The operator must know what to do if an
offline sale stays unconfirmed, alerts fire or stock and credit totals
disagree. Keep the production data store isolated from the demo and the
payment sandbox. Record the pilot's operating scope and approval before
using live customer data.

Use the [pilot cutover runbook](live-shop-pilot.md) to collect shop inputs, rehearse both fallback paths and record the decision.
