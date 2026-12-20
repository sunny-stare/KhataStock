# Returns, supplier receipts, and GST review

## Record a full return

A manager opens Order History, selects **Return**, enters a reason, and
chooses whether the goods go back into sellable stock. The original sale and
invoice stay available. The order shows the recorded return, and a manager
or accountant can open **Return review**.

- Cash records a refund the manager has already paid.
- Khata reverses the original debit. Any settlement remains recorded and
  can leave the customer with credit.
- The provider test workflow requires a signed, processed full refund for
  the recorded capture before a return can be entered. The register does
  not send a refund to the provider.
- Each completed sale supports one full return. Cancelling an order after a
  return or recorded provider capture is refused.

## Receive a supplier invoice

A manager opens **Inventory & GST Audit**, enters the supplier code, name,
invoice number and invoice date, then adds a line for each product received.
Enter the unit cost and the supplier's total tax for each line. Saving
increases physical stock without changing wholesale holds or retail prices.
A supplier code, invoice number and Indian fiscal year identify the receipt.
Split receipts against a single supplier invoice need a separate design.

The operation keeps an internal receiving record for reconciliation.
It does not create a purchase order, supplier payable, or input-tax-credit
claim.

## Review the documents

- `GET /api/supplier-receipts` lists receiving records for managers and
  accountants. The records store source invoice references and integer paise.
- `GET /api/sale-returns/:id` returns the immutable return and tax review
  draft. The draft identifies the original invoice and shows the billed tax
  when it reconciles. Line tax includes saved, reconstructed, or unavailable
  provenance. The source invoice is never regenerated from the return.
- `POST /api/supplier-receipts` and `POST /api/orders/:id/return` accept
  `Idempotency-Key` for safe retries. Manager permission is required.
- PostgreSQL requires migration `003_stock_documents.sql`. Run
  `npm run db:migrate` after backing up the target store. The new records
  are append-only and included in logical backups.

Return reviews are preparation for an accountant. Section 34 and Rule 53
govern GST credit notes, including supplier and recipient details, a
prescribed serial and date, the underlying invoice reference, taxable and
tax amounts, and signature. This review output does not assign a statutory
credit-note number, issue or sign a GST document, adjust output tax, or file
a return. See the [CGST Act](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-31082021.pdf#page=64)
and [CGST Rules, Rule 53](https://cbic-gst.gov.in/pdf/amended-01012022-CGST-Rules-2017-Part-A.pdf#page=62).
