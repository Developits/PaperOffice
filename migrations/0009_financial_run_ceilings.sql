-- Forward-only support for explicitly approved smaller run ceilings.
-- Existing authorization identities, ceilings, spent and held liabilities are untouched.
ALTER TABLE financial_runs DROP CONSTRAINT financial_runs_limit_cents_check;
ALTER TABLE financial_runs ADD CONSTRAINT financial_runs_limit_cents_check
  CHECK (limit_cents BETWEEN 1 AND 100);
