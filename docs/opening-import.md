# Opening stock and Khata CSV preview

Use the `khatastock-opening-v1` format to prepare a new store from a single
cutoff. The catalog prices use the same before-GST convention as the register.
Keep the original exports and the mapping from source identifiers to numeric
IDs. Have the accountant compare the frozen source to the preview by SKU
and account, including amounts the shop owes customers.

Download or copy the templates for [products](../fixtures/opening-v1/templates/products.csv),
[stock](../fixtures/opening-v1/templates/stock.csv) and
[Khata](../fixtures/opening-v1/templates/khata.csv). The two fictional input
sets [A](../fixtures/opening-v1/source-a) and [B](../fixtures/opening-v1/source-b)
use different row and column ordering and normalize to the same opening.

## Format v1

Put the three named files in one directory. Save as comma-separated UTF-8
with an optional BOM. Use LF or CRLF line endings. Quote values containing
commas and double any quotes inside a quoted value. The preview trims cell
edges, skips blank lines and reports errors by the physical line where the
record starts. Use the exact column names in any order. Optional columns
can be omitted or left blank. Each data row must match its header's width.

| File | Required columns | Optional columns |
| --- | --- | --- |
| `products.csv` | `product_id`, `sku`, `name`, `category`, `unit`, `hsn`, `price_inr` | `reorder_level` uses the configured register default when blank. |
| `stock.csv` | `sku`, `on_hand` | `held` defaults to zero. |
| `khata.csv` | `customer_id`, `name`, `credit_limit_inr`, `opening_balance_inr`, `balance_basis` | `type` defaults to `Retail` and also accepts `Wholesale`. |

- Assign stable positive numeric IDs in each collection. SKUs start with
  an ASCII letter or digit, then allow up to 63 more letters, digits, dots,
  underscores or hyphens. SKUs normalize to uppercase. Use one stock row
  for every product, including products with zero stock. Stock quantities
  are nonnegative safe integers. An explicit reorder level is a positive
  safe integer. Held units are part of physical stock and reduce sellable units.
- Enter names, categories and units as text without control characters. Use
  distinct customer display names, adding a stable account reference to the
  display name when two customers share it. Enter the HSN as four, six or
  eight digits and preserve leading zeros. Review the configured HSN-to-tax
  mapping separately with the accountant before billing.
- Enter INR using one to ten digits before an optional decimal point and
  one or two digits after it. Price may be zero. Credit limit must be
  positive. In `opening_balance_inr`, a positive amount is due to the shop,
  a negative amount is customer credit and zero is settled. The report totals
  positive due and the magnitude of credit separately in paise, then subtracts
  credit from due for the net. A shop without Khata customers can use only
  the Khata header.
- Set `balance_basis` to `opening_only` after confirming each balance is the
  net amount at the cutoff. The snapshot starts with empty invoices,
  settlements and audit history. Retain old invoices, settlements, payment
  evidence and source-only fields in the read-only source archive. Keep phone
  and GSTIN data in that archive for this format. The preview rejects extra
  columns such as billed or settled totals. Review the original export to
  confirm the declared basis. A CSV value alone cannot establish its provenance.
  Use the separate native JSON migration path if supported historical records
  need to migrate.

## Preview and verify in rehearsal

```sh
npm run --silent db:preview -- fixtures/opening-v1/source-a
```

The report lists source lines, each product's catalog fields, stock and
price, each Khata opening balance and limit, and the aggregate totals. The
command never opens a database connection or modifies any files. Exit `1`
means the JSON report contains errors to resolve. Exit `2` indicates invalid
command usage. Keep real previews and snapshots private.

Once the report is approved, redirect the proposed snapshot to a new private
UTF-8 file. On Windows use PowerShell 7 or a shell that preserves UTF-8.
Check that the preview command succeeded before invoking the importer.
An invalid preview with `--snapshot` emits its error report to stderr and
leaves stdout empty.

```sh
npm run --silent db:preview -- fixtures/opening-v1/source-a --snapshot > opening.json
```

Point the database CLI at an empty disposable PostgreSQL store. Follow the
[database setup](postgresql.md) for the URL and migration prerequisites, then
run the existing commands against the proposed snapshot.

```sh
npm run db:migrate
npm run db:import -- opening.json
npm run db:verify
```

Compare the imported rows and opening journal and movements against the
preview. Run a reference sale on the rehearsal store and verify held stock,
the Khata posting and the printed invoice. Repeat against a fresh disposable
store to verify the same opening. Follow the [pilot runbook](live-shop-pilot.md)
for shop approval and the live cutoff.
