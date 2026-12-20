ALTER TABLE khatastock.operation_keys DROP CONSTRAINT operation_keys_kind_check;
ALTER TABLE khatastock.operation_keys ADD CONSTRAINT operation_keys_kind_check
  CHECK (kind IN ('checkout', 'settlement', 'supplier_receipt', 'sale_return'));

CREATE TABLE khatastock.supplier_receipts (
  ordinal bigint PRIMARY KEY CHECK (ordinal >= 0),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object')
);
CREATE UNIQUE INDEX supplier_invoice_once ON khatastock.supplier_receipts
  ((record->>'supplierCode'), (record->>'fiscalYear'), (record->>'invoiceNumber'));

CREATE TABLE khatastock.sale_returns (
  ordinal bigint PRIMARY KEY CHECK (ordinal >= 0),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object')
);
CREATE UNIQUE INDEX sale_return_once ON khatastock.sale_returns ((record->>'orderId'));

CREATE TRIGGER protect_supplier_receipts BEFORE UPDATE OR DELETE OR TRUNCATE ON khatastock.supplier_receipts
FOR EACH STATEMENT EXECUTE FUNCTION khatastock.reject_history_rewrite();
CREATE TRIGGER protect_sale_returns BEFORE UPDATE OR DELETE OR TRUNCATE ON khatastock.sale_returns
FOR EACH STATEMENT EXECUTE FUNCTION khatastock.reject_history_rewrite();
