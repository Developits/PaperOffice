-- Additive: existing applications and receipts keep their prior contract.
ALTER TABLE applications ADD COLUMN onboarding_version integer NOT NULL DEFAULT 1;
ALTER TABLE applications ADD COLUMN onboarding_pending jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE applications ADD COLUMN parents_permits text CHECK (parents_permits IN ('BOTH','FATHER','MOTHER','NEITHER'));
ALTER TABLE applications ADD COLUMN sponsor_parts jsonb;
ALTER TABLE applications DROP CONSTRAINT applications_visa_type_check;
ALTER TABLE applications ADD CONSTRAINT applications_visa_type_check CHECK (visa_type IN ('ITALY_FAMILY','ITALY_STUDENT','ITALY_WORK','ITALY_ASYLUM','OUTSIDE_ITALY','UNSPECIFIED'));
