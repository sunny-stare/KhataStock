LOCK TABLE khatastock.store IN ACCESS EXCLUSIVE MODE;

CREATE TABLE khatastock.journal (
  ordinal bigint PRIMARY KEY CHECK (ordinal >= 0),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object')
);

CREATE TABLE khatastock.stock_movements (
  ordinal bigint PRIMARY KEY CHECK (ordinal >= 0),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object')
);

CREATE TABLE khatastock.operation_keys (
  ordinal bigint PRIMARY KEY CHECK (ordinal >= 0),
  record jsonb NOT NULL,
  kind text GENERATED ALWAYS AS (record->>'kind') STORED NOT NULL CHECK (kind IN ('checkout', 'settlement')),
  key text GENERATED ALWAYS AS (record->>'key') STORED NOT NULL CHECK (key ~ '^[A-Za-z0-9._:-]{1,128}$'),
  UNIQUE (kind, key),
  CHECK (COALESCE(record->>'digest', '') ~ '^[0-9a-f]{64}$' AND
         COALESCE(record->'response'->>'status', '') = '201' AND
         COALESCE(jsonb_typeof(record->'response'->'body'), '') = 'object')
);

INSERT INTO khatastock.journal (ordinal, record)
SELECT row_number() OVER (ORDER BY ordinal, id) - 1,
       jsonb_build_object('entityId', id, 'kind', 'opening', 'referenceId', id,
                          'opening', COALESCE((record->>'openingBalance')::bigint, 0),
                          'billed', COALESCE((record->>'totalBilled')::bigint, 0),
                          'settled', COALESCE((record->>'totalSettled')::bigint, 0))
FROM khatastock.customers;

INSERT INTO khatastock.stock_movements (ordinal, record)
SELECT row_number() OVER (ORDER BY ordinal, id) - 1,
       jsonb_build_object('entityId', id, 'kind', 'opening', 'referenceId', id,
                          'onHand', COALESCE(stock, 0), 'held', held)
FROM khatastock.products;

CREATE FUNCTION khatastock.reject_history_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'KhataStock history is append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER protect_journal BEFORE UPDATE OR DELETE OR TRUNCATE ON khatastock.journal
FOR EACH STATEMENT EXECUTE FUNCTION khatastock.reject_history_rewrite();
CREATE TRIGGER protect_stock_movements BEFORE UPDATE OR DELETE OR TRUNCATE ON khatastock.stock_movements
FOR EACH STATEMENT EXECUTE FUNCTION khatastock.reject_history_rewrite();
CREATE TRIGGER protect_operation_keys BEFORE UPDATE OR DELETE OR TRUNCATE ON khatastock.operation_keys
FOR EACH STATEMENT EXECUTE FUNCTION khatastock.reject_history_rewrite();
