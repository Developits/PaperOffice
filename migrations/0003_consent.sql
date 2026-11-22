CREATE TABLE consent_records (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  contact_id TEXT NOT NULL REFERENCES contacts(id),
  purpose TEXT NOT NULL CHECK(purpose IN ('SENSITIVE_MEDIA')),
  notice_version TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('GRANTED','WITHDRAWN','EXPIRED')),
  granted_at TIMESTAMPTZ,
  withdrawn_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX one_active_consent ON consent_records(application_id,contact_id,purpose)
  WHERE state='GRANTED';
CREATE INDEX consent_lookup ON consent_records(application_id,contact_id,purpose,state);
