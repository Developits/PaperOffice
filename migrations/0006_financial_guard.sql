-- Application authorization ledger, deliberately independent of document retention.
CREATE FUNCTION financial_utc_period(at_time timestamptz) RETURNS date
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT date_trunc('month', at_time AT TIME ZONE 'UTC')::date $$;
CREATE TABLE financial_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  frozen boolean NOT NULL DEFAULT false,
  freeze_reason text CHECK(freeze_reason IN ('PROVIDER_BOUND_EXCEEDED','UNDERQUOTED_CONFIRMED_COST'))
);
CREATE TABLE financial_periods (
  period date PRIMARY KEY,
  limit_cents integer NOT NULL CHECK(limit_cents BETWEEN 0 AND 500),
  spent_cents bigint NOT NULL DEFAULT 0 CHECK(spent_cents >= 0),
  held_cents bigint NOT NULL DEFAULT 0 CHECK(held_cents >= 0)
);
CREATE TABLE financial_reservations (
  id uuid PRIMARY KEY,
  period date NOT NULL REFERENCES financial_periods(period),
  scope text NOT NULL CHECK(length(scope) BETWEEN 1 AND 1000),
  quote_evidence text NOT NULL CHECK(length(quote_evidence) BETWEEN 1 AND 1000),
  quote_snapshot jsonb NOT NULL CHECK(jsonb_typeof(quote_snapshot)='object'),
  reserved_cents integer NOT NULL CHECK(reserved_cents BETWEEN 1 AND 500),
  actual_cents bigint CHECK(actual_cents >= 0),
  reconciliation_evidence text CHECK(length(reconciliation_evidence) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reconciled_at timestamptz,
  CHECK((actual_cents IS NULL AND reconciled_at IS NULL AND reconciliation_evidence IS NULL)
     OR (actual_cents IS NOT NULL AND reconciled_at IS NOT NULL AND reconciliation_evidence IS NOT NULL))
);
CREATE INDEX financial_unresolved ON financial_reservations(period) WHERE actual_cents IS NULL;
