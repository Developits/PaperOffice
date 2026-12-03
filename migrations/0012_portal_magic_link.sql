-- Additive migration for PaperOffice v4.0:
-- Meta Cloud API (text-only) + Cloudflare Pages Magic-Link Upload Portal + Admin Exceptions Dashboard.
-- Preserves all existing contacts, applications, students, drive_folders, and 2027 sheet_rows receipts.

CREATE TABLE upload_tokens (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  contact_id TEXT NOT NULL REFERENCES contacts(id),
  token_hmac TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ
);
CREATE INDEX upload_tokens_active_app ON upload_tokens(application_id, expires_at) WHERE revoked_at IS NULL;

CREATE TABLE phone_link_requests (
  id TEXT PRIMARY KEY,
  existing_student_id TEXT NOT NULL REFERENCES students(id),
  existing_application_id TEXT NOT NULL REFERENCES applications(id),
  requesting_contact_id TEXT NOT NULL REFERENCES contacts(id),
  token_hmac TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED')),
  decided_by TEXT REFERENCES admin_principals(contact_id),
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  decided_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX phone_link_pending_contact ON phone_link_requests(requesting_contact_id) WHERE state = 'PENDING';

CREATE TABLE admin_sessions (
  id TEXT PRIMARY KEY,
  token_hmac TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ
);

ALTER TABLE applications DROP CONSTRAINT applications_status_check;
ALTER TABLE applications ADD CONSTRAINT applications_status_check
  CHECK (status IN (
    'ONBOARDING', 'AWAITING_PASSPORT', 'PASSPORT_PENDING',
    'AWAITING_OWNER_APPROVAL', 'AWAITING_PHONE_LINK', 'PASSPORT_SYNCING',
    'PASSPORT_RECOVERY', 'COLLECTING', 'AWAITING_FINAL_CONFIRMATION',
    'COMPLETE', 'ARCHIVED'
  ));

ALTER TABLE documents ADD COLUMN target_part_code TEXT;
ALTER TABLE documents ADD COLUMN last_error_code TEXT;

ALTER TABLE owner_assignment_requests ALTER COLUMN passport_document_id DROP NOT NULL;

ALTER TABLE outbox ADD COLUMN cipher_meta TEXT;
