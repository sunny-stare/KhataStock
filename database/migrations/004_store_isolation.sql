ALTER TABLE khatastock.store DROP COLUMN singleton;
ALTER TABLE khatastock.store ADD COLUMN store_id text NOT NULL DEFAULT 'default'
  CHECK (store_id ~ '^[a-z0-9][a-z0-9_-]{0,62}$');
ALTER TABLE khatastock.store ADD PRIMARY KEY (store_id);
ALTER TABLE khatastock.store ALTER COLUMN store_id DROP DEFAULT;

DO $$
DECLARE
  table_name text;
  key_column text;
BEGIN
  FOR table_name, key_column IN VALUES
    ('products', 'id'), ('customers', 'id'), ('orders', 'id'),
    ('settlements', 'id'), ('audit_log', 'id'), ('journal', 'ordinal'),
    ('stock_movements', 'ordinal'), ('operation_keys', 'ordinal'),
    ('supplier_receipts', 'ordinal'), ('sale_returns', 'ordinal')
  LOOP
    EXECUTE format('ALTER TABLE khatastock.%I ADD COLUMN store_id text NOT NULL
      DEFAULT ''default'' REFERENCES khatastock.store (store_id)', table_name);
    EXECUTE format('ALTER TABLE khatastock.%I DROP CONSTRAINT %I,
      ADD PRIMARY KEY (store_id, %I), ALTER COLUMN store_id DROP DEFAULT',
      table_name, table_name || '_pkey', key_column);
  END LOOP;
END;
$$;

ALTER TABLE khatastock.operation_keys DROP CONSTRAINT operation_keys_kind_key_key;
ALTER TABLE khatastock.operation_keys ADD UNIQUE (store_id, kind, key);
ALTER TABLE khatastock.operation_keys DROP CONSTRAINT operation_keys_kind_check;
ALTER TABLE khatastock.operation_keys ADD CONSTRAINT operation_keys_kind_check
  CHECK (kind IN ('checkout', 'settlement', 'supplier_receipt', 'sale_return', 'stock_transfer'));

DROP INDEX khatastock.supplier_invoice_once;
CREATE UNIQUE INDEX supplier_invoice_once ON khatastock.supplier_receipts
  (store_id, (record->>'supplierCode'), (record->>'fiscalYear'), (record->>'invoiceNumber'));
DROP INDEX khatastock.sale_return_once;
CREATE UNIQUE INDEX sale_return_once ON khatastock.sale_returns (store_id, (record->>'orderId'));
