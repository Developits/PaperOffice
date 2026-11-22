SET TIME ZONE 'UTC';

CREATE TABLE owners (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  drive_root_id TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  wa_lookup_hmac TEXT NOT NULL UNIQUE,
  cipher_wa_address TEXT NOT NULL,
  last_inbound_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE students (
  id TEXT PRIMARY KEY,
  cipher_confirmed_full_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  profile_revision INTEGER NOT NULL DEFAULT 0 CHECK(profile_revision >= 0)
);

CREATE TABLE passport_identities (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id),
  passport_lookup_hmac TEXT NOT NULL UNIQUE,
  cipher_passport_number TEXT NOT NULL,
  issuing_country TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('CURRENT','HISTORICAL','REVOKED')),
  confirmed_at TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX one_current_passport ON passport_identities(student_id) WHERE status='CURRENT';

CREATE TABLE applications (
  id TEXT PRIMARY KEY,
  student_id TEXT REFERENCES students(id),
  owner_id TEXT REFERENCES owners(id),
  degree TEXT CHECK(degree IN ('BACHELOR','MASTER')),
  current_country TEXT,
  visa_type TEXT CHECK(visa_type IN ('ITALY_FAMILY','ITALY_ASYLUM','OUTSIDE_ITALY','UNSPECIFIED')),
  status TEXT NOT NULL CHECK(status IN ('ONBOARDING','AWAITING_PASSPORT','PASSPORT_PENDING','AWAITING_OWNER_APPROVAL','PASSPORT_SYNCING','COLLECTING','COMPLETE','PASSPORT_RECOVERY','ARCHIVED')),
  onboarding_step TEXT,
  locale TEXT NOT NULL DEFAULT 'en' CHECK(locale IN ('en','bn')),
  confirmed_nationality TEXT,
  owner_approved_at TIMESTAMPTZ,
  last_media_at TIMESTAMPTZ,
  batch_generation INTEGER NOT NULL DEFAULT 0,
  last_summary_generation INTEGER NOT NULL DEFAULT -1,
  revision INTEGER NOT NULL DEFAULT 0,
  checklist_revision INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)),
  paused_reason TEXT,
  privacy_notice_version TEXT,
  privacy_ack_at TIMESTAMPTZ,
  last_activity_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX one_active_application ON applications(student_id)
  WHERE student_id IS NOT NULL AND status <> 'ARCHIVED';
CREATE INDEX applications_status_expiry ON applications(status,expires_at);

CREATE TABLE contact_applications (
  contact_id TEXT NOT NULL REFERENCES contacts(id),
  application_id TEXT NOT NULL REFERENCES applications(id),
  authorization_state TEXT NOT NULL CHECK(authorization_state IN ('PENDING','AUTHORIZED','REVOKED')),
  relationship TEXT NOT NULL DEFAULT 'SELF',
  reminder_opt_in INTEGER NOT NULL DEFAULT 0 CHECK(reminder_opt_in IN (0,1)),
  reminder_opt_in_at TIMESTAMPTZ,
  last_reminder_at TIMESTAMPTZ,
  last_reminder_slot TEXT,
  authorized_at TIMESTAMPTZ,
  PRIMARY KEY(contact_id,application_id)
);

CREATE TABLE conversations (
  contact_id TEXT PRIMARY KEY REFERENCES contacts(id),
  selected_application_id TEXT REFERENCES applications(id),
  expected_action TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE checklist_versions (
  id INTEGER PRIMARY KEY,
  rules_json JSONB NOT NULL CHECK(jsonb_typeof(rules_json)='object'),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE requirements (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  category TEXT NOT NULL,
  mandatory INTEGER NOT NULL CHECK(mandatory IN (0,1)),
  checklist_revision INTEGER NOT NULL,
  required_parts_json JSONB NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(required_parts_json)='array'),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  status TEXT NOT NULL CHECK(status IN ('MISSING','PARTIAL','PENDING','SAVED','EXEMPT')),
  exception_reason_code TEXT,
  exception_staff_id TEXT,
  exception_at TIMESTAMPTZ,
  UNIQUE(application_id,category,checklist_revision)
);
CREATE UNIQUE INDEX active_requirement ON requirements(application_id,category) WHERE active=1;
CREATE INDEX requirements_progress ON requirements(application_id,active,mandatory,status);

CREATE TABLE inbound_messages (
  id TEXT PRIMARY KEY,
  contact_id TEXT NOT NULL REFERENCES contacts(id),
  application_id TEXT REFERENCES applications(id),
  kind TEXT NOT NULL,
  cipher_minimal_event TEXT,
  received_at TIMESTAMPTZ NOT NULL,
  processing_state TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX inbox_state ON inbound_messages(processing_state,received_at);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  source_message_id TEXT UNIQUE REFERENCES inbound_messages(id),
  category TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK(state IN ('RECEIVED','STAGED','VALIDATED','EXTRACTING','AWAITING_CONFIRMATION','CONFIRMED','SYNCING','SAVED','POLICY_BLOCKED','QUARANTINED','NEEDS_REUPLOAD','NEEDS_CLASSIFICATION','STAFF_REVIEW','RETRYABLE_ERROR','SUPERSEDED','DEFERRED','EXPIRED')),
  replaces_document_id TEXT REFERENCES documents(id),
  queue_sequence BIGINT,
  batch_generation INTEGER NOT NULL DEFAULT 0,
  deferred_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  saved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX documents_application_state ON documents(application_id,state);

CREATE TABLE document_parts (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id),
  part_code TEXT NOT NULL,
  staging_key TEXT UNIQUE,
  cipher_media_id TEXT,
  mime_type TEXT,
  byte_size BIGINT CHECK(byte_size >= 0),
  sha256 TEXT,
  drive_file_id TEXT UNIQUE,
  scan_status TEXT NOT NULL DEFAULT 'PENDING',
  temporary_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE(document_id,part_code)
);
CREATE INDEX document_parts_hash ON document_parts(sha256);

CREATE TABLE document_requirements (
  document_id TEXT NOT NULL REFERENCES documents(id),
  requirement_id TEXT NOT NULL REFERENCES requirements(id),
  part_code TEXT NOT NULL DEFAULT 'SINGLE',
  accepted INTEGER NOT NULL DEFAULT 0 CHECK(accepted IN (0,1)),
  PRIMARY KEY(document_id,requirement_id,part_code)
);

CREATE TABLE extractions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id),
  revision INTEGER NOT NULL,
  schema_version TEXT NOT NULL,
  ocr_version TEXT,
  model_id TEXT,
  ocr_staging_key TEXT,
  result_staging_key TEXT,
  status TEXT NOT NULL,
  page_count INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ,
  UNIQUE(document_id,revision)
);

CREATE TABLE field_candidates (
  id TEXT PRIMARY KEY,
  extraction_id TEXT NOT NULL REFERENCES extractions(id),
  field_key TEXT NOT NULL,
  cipher_raw_value TEXT,
  cipher_normalized_value TEXT,
  cipher_evidence TEXT,
  source_page INTEGER,
  ocr_confidence DOUBLE PRECISION,
  validation_state TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE(extraction_id,field_key)
);

CREATE TABLE confirmations (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  document_id TEXT REFERENCES documents(id),
  extraction_id TEXT REFERENCES extractions(id),
  document_revision INTEGER,
  contact_id TEXT NOT NULL REFERENCES contacts(id),
  token_hmac TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('OPEN','CONFIRMED','REJECTED','EXPIRED','CANCELLED','DEFERRED')),
  cipher_approved_snapshot TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX one_open_confirmation_per_contact ON confirmations(contact_id) WHERE status='OPEN';

CREATE TABLE student_fields (
  application_id TEXT NOT NULL REFERENCES applications(id),
  field_key TEXT NOT NULL,
  cipher_confirmed_value TEXT,
  state TEXT NOT NULL CHECK(state IN ('NOT_PROVIDED','CONFIRMED','SYNC_PENDING','SYNCED','CONFLICT')),
  source_document_id TEXT REFERENCES documents(id),
  source_candidate_id TEXT REFERENCES field_candidates(id),
  source_kind TEXT NOT NULL DEFAULT 'STUDENT' CHECK(source_kind IN ('STUDENT','SHEETS_MANUAL','STAFF','DERIVED')),
  confirmation_id TEXT REFERENCES confirmations(id),
  revision INTEGER NOT NULL,
  confirmed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(application_id,field_key)
);

CREATE TABLE drive_folders (
  id TEXT PRIMARY KEY,
  folder_key TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL REFERENCES owners(id),
  country_code TEXT,
  student_id TEXT REFERENCES students(id),
  parent_drive_id TEXT NOT NULL,
  drive_id TEXT UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('RESERVED','CREATED','REVIEW')),
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE sheet_counters (
  spreadsheet_id TEXT NOT NULL,
  sheet_tab_id TEXT NOT NULL,
  next_row INTEGER NOT NULL CHECK(next_row >= 2),
  PRIMARY KEY(spreadsheet_id,sheet_tab_id)
);

CREATE TABLE sheet_rows (
  student_id TEXT PRIMARY KEY REFERENCES students(id),
  spreadsheet_id TEXT NOT NULL,
  sheet_tab_id TEXT NOT NULL,
  row_number INTEGER NOT NULL CHECK(row_number >= 2),
  last_verified_revision INTEGER NOT NULL DEFAULT 0,
  cipher_last_verified_projection TEXT,
  last_reconciled_at TIMESTAMPTZ,
  state TEXT NOT NULL CHECK(state IN ('RESERVED','WRITTEN','REVIEW')),
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE(spreadsheet_id,sheet_tab_id,row_number)
);

CREATE TABLE sync_jobs (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  document_id TEXT REFERENCES documents(id),
  confirmation_id TEXT NOT NULL UNIQUE REFERENCES confirmations(id),
  target_revision INTEGER NOT NULL,
  state TEXT NOT NULL,
  checkpoint TEXT NOT NULL,
  cipher_upload_session TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ,
  lease_token TEXT,
  lease_until TIMESTAMPTZ,
  last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX sync_retry ON sync_jobs(state,next_attempt_at);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  application_id TEXT REFERENCES applications(id),
  document_id TEXT REFERENCES documents(id),
  kind TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('QUEUED','RUNNING','SUCCEEDED','RETRY','DEAD')),
  checkpoint TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ,
  lease_token TEXT,
  lease_until TIMESTAMPTZ,
  last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX jobs_poll ON jobs(state,next_attempt_at);

CREATE TABLE application_leases (
  application_id TEXT PRIMARY KEY REFERENCES applications(id),
  lease_token TEXT NOT NULL,
  fence BIGINT NOT NULL,
  lease_until TIMESTAMPTZ NOT NULL
);

CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  contact_id TEXT NOT NULL REFERENCES contacts(id),
  application_id TEXT REFERENCES applications(id),
  message_kind TEXT NOT NULL,
  recipient_role TEXT NOT NULL DEFAULT 'STUDENT' CHECK(recipient_role IN ('STUDENT','ADMIN')),
  expected_batch_generation INTEGER,
  cipher_minimal_payload TEXT NOT NULL,
  provider_message_id TEXT UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('QUEUED','SENDING','SENT','UNKNOWN','RETRY','CANCELLED')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX outbox_retry ON outbox(state,next_attempt_at);

CREATE TABLE admin_principals (
  contact_id TEXT PRIMARY KEY REFERENCES contacts(id),
  role TEXT NOT NULL CHECK(role IN ('ADMIN','STAFF')),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE owner_assignment_requests (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  passport_document_id TEXT NOT NULL REFERENCES documents(id),
  passport_revision INTEGER NOT NULL,
  token_hmac TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('PENDING','APPROVED','EXPIRED','CANCELLED')),
  approved_owner_id TEXT REFERENCES owners(id),
  approved_by TEXT REFERENCES admin_principals(contact_id),
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  decided_at TIMESTAMPTZ,
  UNIQUE(application_id,passport_document_id,passport_revision),
  CHECK(state <> 'APPROVED' OR (approved_owner_id IS NOT NULL AND approved_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE UNIQUE INDEX owner_request_pending ON owner_assignment_requests(application_id) WHERE state='PENDING';
CREATE UNIQUE INDEX document_queue_order ON documents(application_id,queue_sequence) WHERE queue_sequence IS NOT NULL;

CREATE TABLE sheet_edit_conflicts (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id),
  field_key TEXT NOT NULL,
  base_revision INTEGER NOT NULL,
  cipher_base_value TEXT,
  cipher_sheet_value TEXT,
  cipher_db_value TEXT,
  state TEXT NOT NULL CHECK(state IN ('OPEN','RESOLVED','DISMISSED')),
  created_at TIMESTAMPTZ NOT NULL,
  resolved_at TIMESTAMPTZ,
  resolved_by TEXT REFERENCES admin_principals(contact_id)
);
CREATE UNIQUE INDEX sheet_conflict_open ON sheet_edit_conflicts(student_id,field_key) WHERE state='OPEN';

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  application_id TEXT REFERENCES applications(id),
  actor_kind TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  object_id TEXT,
  result_code TEXT NOT NULL,
  event_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX audit_application ON audit_events(application_id,event_at);
