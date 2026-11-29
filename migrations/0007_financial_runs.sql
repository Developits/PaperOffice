-- Calendar-independent authorization: explicit operator provisioning, never runtime auto-create.
CREATE TABLE financial_runs (
  id uuid PRIMARY KEY,
  limit_cents integer NOT NULL DEFAULT 100 CHECK(limit_cents = 100),
  authorization_evidence text NOT NULL CHECK(length(trim(authorization_evidence)) BETWEEN 1 AND 1000),
  spent_cents bigint NOT NULL DEFAULT 0 CHECK(spent_cents >= 0),
  held_cents bigint NOT NULL DEFAULT 0 CHECK(held_cents >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION financial_run_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.limit_cents IS DISTINCT FROM OLD.limit_cents
     OR NEW.authorization_evidence IS DISTINCT FROM OLD.authorization_evidence
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'FINANCIAL_RUN_AUTHORIZATION_IMMUTABLE';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER financial_run_immutable BEFORE UPDATE ON financial_runs
FOR EACH ROW EXECUTE FUNCTION financial_run_immutable();
ALTER TABLE financial_reservations ADD COLUMN run_id uuid REFERENCES financial_runs(id);
CREATE INDEX financial_reservations_run ON financial_reservations(run_id);
