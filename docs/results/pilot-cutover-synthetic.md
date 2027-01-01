# Synthetic pilot cutover rehearsal

On 1 January 2027, the v1.0.0 tree at
`13220cd0bf5fbba59d448e6fc7a99ee3c1418f6d` was unpacked to a disposable
register directory and installed from the lockfile. The run used Node.js
22.14.0, a loopback PostgreSQL 17 server and the tagged four-product,
two-account fixture. The JSON source file and both databases were synthetic.
[Raw report](pilot-cutover-synthetic.json)

| Check | Result |
| --- | --- |
| Cutoff to verified PostgreSQL target | 2.077 s. Compared source and target counts, stock, Khata balances, billed totals, and invoice GST provenance. A reprint of the existing ₹105 invoice matched byte for byte. |
| Fallback before a target write | Reopened the authenticated JSON register in 26 ms, reprinted the same invoice, and confirmed that the target and the source bytes stayed unchanged. |
| Restore after an acknowledged target write | Fenced the target after its ₹50.05 settlement, backed up the store, restored an empty database, and replayed the original key. Restore, replay, comparison and cleanup took 2.932 s from the prepared backup. |
| Final reconciliation | One sale, one settlement and ₹54.95 due. Rice had two physical and two held units, with zero sellable. The invoice matched byte for byte and the settlement replay matched every parsed receipt field. Both databases were dropped. |

The first attempt compared the serialized settlement response bytes. PostgreSQL
JSONB returned the same receipt fields in a different key order after restore.
The repeat checked the parsed receipt and confirmed exactly one settlement and
unchanged database state after replay. The invoice check continued to compare
raw bytes. The exercise did not change application behavior.

The drill used the native `db:migrate`, `db:import`, `db:verify` and
`db:backup` commands and authenticated register APIs. To repeat it, start from
the tagged version in an isolated directory, use the fixture to write and
dispatch one Khata sale in JSON mode, and close that register before importing
its copied snapshot into an empty PostgreSQL store. Compare the invoice and
the inventory and credit records. Close the target before a PostgreSQL write,
reopen the JSON copy and inspect the invoice. Then close JSON, open the
PostgreSQL target, record one settlement with an operation key, fence writes,
take a backup, and restore it to a second empty database. Replay the recorded
request and original key under the same staff identity and compare the receipt,
invoice and verification output. [PostgreSQL recovery commands](../postgresql.md#history-and-recovery)

These are timings for a small synthetic dataset on one host. The shop's
source format, workload, backups, devices, approvals and downtime remain
to be rehearsed on the selected deployment. [Pilot runbook](../live-shop-pilot.md)
