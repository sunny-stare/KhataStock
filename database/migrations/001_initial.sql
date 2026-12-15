CREATE TABLE khatastock.store (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  initialized boolean NOT NULL DEFAULT false,
  next_order_id bigint NOT NULL CHECK (next_order_id > 0),
  next_settlement_id bigint NOT NULL CHECK (next_settlement_id > 0),
  extras jsonb NOT NULL DEFAULT '{}'
);
INSERT INTO khatastock.store (next_order_id, next_settlement_id) VALUES (1001, 501);

CREATE TABLE khatastock.products (
  id bigint PRIMARY KEY CHECK (id > 0),
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object'),
  stock bigint GENERATED ALWAYS AS ((record->>'stock')::bigint) STORED,
  held bigint GENERATED ALWAYS AS (COALESCE((record->>'reserved')::bigint, 0)) STORED,
  CHECK (stock >= 0 AND held >= 0)
);

CREATE TABLE khatastock.customers (
  id bigint PRIMARY KEY CHECK (id > 0),
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object'),
  balance_paise bigint GENERATED ALWAYS AS (
    COALESCE((record->>'openingBalance')::bigint, 0) +
    COALESCE((record->>'totalBilled')::bigint, 0) -
    COALESCE((record->>'totalSettled')::bigint, 0)
  ) STORED
);

CREATE TABLE khatastock.orders (
  id bigint PRIMARY KEY CHECK (id > 0),
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object'),
  total_paise bigint GENERATED ALWAYS AS ((record->>'total')::bigint) STORED
);

CREATE TABLE khatastock.settlements (
  id bigint PRIMARY KEY CHECK (id > 0),
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object'),
  amount_paise bigint GENERATED ALWAYS AS ((record->>'amount')::bigint) STORED
);

CREATE TABLE khatastock.audit_log (
  id bigint PRIMARY KEY CHECK (id >= 0),
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object')
);
