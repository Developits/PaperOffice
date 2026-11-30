# DATABASE — PostgreSQL schema and Google Sheets projection

**Version:** 3.0 | **Date:** 2026-11-18 | **Status:** proposed initial schema; migrations must be tested before deployment

See [PRD.md](PRD.md) for business rules and [ARCHITECTURE.md](ARCHITECTURE.md) for orchestration. PostgreSQL remains the authoritative workflow ledger after synchronization to Sheets. Do not store binaries or large OCR text in database rows. Private encrypted VPS staging holds temporary bytes. UUIDs are internal identifiers; passport number is the unique student business ID. All timestamp columns use PostgreSQL `TIMESTAMPTZ`; use UTC for session timezone and serialize ISO-8601 UTC at API boundaries. IDs remain TEXT containing server-generated UUIDs (except explicit external IDs). Use server-generated random UUIDs and parameterized SQL. Never log bound sensitive values.

## Current additive migration: 0010 onboarding residence

The initial SQL below remains historical. `migrations/0010_onboarding_residence.sql` adds `applications.onboarding_version` (default 1, preserving existing records), `onboarding_pending` JSONB, explicit `parents_permits` applicability and `sponsor_parts`, and extends the visa CHECK to ITALY_STUDENT / ITALY_WORK. New privacy acknowledgements select v2 without bulk-rewriting existing applications or receipts. Pending contacts/preferences are authenticated encrypted envelopes inside JSONB; route country/degree/visa and opaque fresh confirmation tokens are non-sensitive routing metadata. Each corrected pending value replaces its code; confirmation clears the pending revision. Existing encrypted identity, unique passport, row and sync ledgers remain authoritative.

V2 creates no requirements until onboarding questions/applicability are confirmed. Parents BOTH/FATHER/MOTHER determine exact parts; NEITHER/unresolved uses an unsatisfiable staff-review sentinel. Sponsor documents similarly require a protected staff-defined, nonempty part list and reason. These are never EXEMPT. Definitions and unresolved staff needs are audited; admin notifications contain opaque case/reason only. Shared sync validation now checks exact parts even when only one is required. Previously SAVED common evidence is retained on checklist revision; parents/sponsor applicability must be reviewed rather than copied as SAVED.

Stable HSC/SSC keys and existing Sheet headers remain compatible; human-facing labels use 12th/10th Grade. Append-only projection headers: Desired Program, Desired University, Desired City, Bachelor Syllabus URL, Sponsor Documents URL(s). This does not establish compatibility with a supplied live Information/File check workbook. Destination mapping and tab/column readback must be independently approved before writer activation; see [ONBOARDING_RESIDENCE_V2.md](docs/ONBOARDING_RESIDENCE_V2.md). Migration tested only in disposable PostgreSQL; never applied to pilot/production here.

## 1. Entity relationships

```mermaid
erDiagram
  CONTACTS ||--o{ CONTACT_APPLICATIONS : accesses
  APPLICATIONS ||--o{ CONTACT_APPLICATIONS : authorizes
  OWNERS ||--o{ APPLICATIONS : owns
  STUDENTS ||--o{ APPLICATIONS : has
  STUDENTS ||--o{ PASSPORT_IDENTITIES : identifies
  APPLICATIONS ||--o{ REQUIREMENTS : needs
  APPLICATIONS ||--o{ DOCUMENTS : receives
  DOCUMENTS ||--o{ DOCUMENT_PARTS : comprises
  DOCUMENTS ||--o{ EXTRACTIONS : yields
  EXTRACTIONS ||--o{ FIELD_CANDIDATES : contains
  DOCUMENTS ||--o{ CONFIRMATIONS : approves
  APPLICATIONS ||--o{ STUDENT_FIELDS : confirms
  DOCUMENTS ||--o{ SYNC_JOBS : synchronizes
  STUDENTS ||--o| SHEET_ROWS : projects
  APPLICATIONS ||--o{ JOBS : runs
```

## 2. Proposed initial migration (SQL)

This is a concrete starting schema, not a deployed database. Use separate migration files for later changes. Target PostgreSQL 17, versioned migrations using node-postgres with migration lock and transaction. Test constraints, partial unique indexes and foreign keys on local/staging PostgreSQL. Keep pg-boss managed tables in a separate schema; do not hand-author its internal tables. `cipher_*` columns contain an authenticated encrypted envelope with key version and nonce, not plaintext. Nullable FKs are intentional before passport confirmation. App-level checks enforce same-application references on records with multiple IDs and validate ISO formats. `CHECK` values may be extended via versioned migrations. Do not put a passport number or personal name into a primary key.

```sql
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
  visa_type TEXT CHECK(visa_type IN ('ITALY_FAMILY','ITALY_ASYLUM','OUTSIDE_ITALY')),
  status TEXT NOT NULL CHECK(status IN ('ONBOARDING','AWAITING_PASSPORT','PASSPORT_PENDING','AWAITING_OWNER_APPROVAL','PASSPORT_SYNCING','COLLECTING','COMPLETE','ARCHIVED')),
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
  id TEXT PRIMARY KEY,                   -- Meta message ID scoped to phone number
  contact_id TEXT NOT NULL REFERENCES contacts(id),
  application_id TEXT REFERENCES applications(id),
  kind TEXT NOT NULL,
  cipher_minimal_event TEXT,            -- short retention; not raw webhook dump
  received_at TIMESTAMPTZ NOT NULL,
  processing_state TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX inbox_state ON inbound_messages(processing_state,received_at);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  source_message_id TEXT UNIQUE REFERENCES inbound_messages(id),
  category TEXT,                        -- null until identified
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
  part_code TEXT NOT NULL,              -- SINGLE, FRONT, BACK, PAGE_01, PARENT_01 etc.
  staging_key TEXT UNIQUE,                   -- null after verified cleanup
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
  result_staging_key TEXT,                   -- encrypted temporary detailed response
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
  document_id TEXT REFERENCES documents(id), -- null for non-document data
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
  state TEXT NOT NULL CHECK(state IN ('NOT_PROVIDED','CONFIRMED','CONFLICT','SYNC_PENDING','SYNCED')),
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
  folder_key TEXT NOT NULL UNIQUE,      -- opaque owner/country/student UUID namespace
  owner_id TEXT NOT NULL REFERENCES owners(id),
  country_code TEXT,
  student_id TEXT REFERENCES students(id),
  parent_drive_id TEXT NOT NULL,
  drive_id TEXT UNIQUE,                -- reserve generated id prior to creation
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
  actor_id TEXT,                        -- internal pseudonymous identifier
  action TEXT NOT NULL,
  object_id TEXT,
  result_code TEXT NOT NULL,
  event_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX audit_application ON audit_events(application_id,event_at);
```

### Invariants beyond SQL

- A `passport_lookup_hmac` is derived on server with keyed HMAC-SHA256 over validated normalized passport number. Normalize trim/uppercase, preserve leading zeros; remove separators only if documented as non-significant for the issuing country; never silently substitute O/0. MVP enforces global passport-number uniqueness per owner's request; cross-country collision => staff review (possible future issuer+number migration). Store issuing country and immutable UUID. Hash is pseudonymous personal data; use purpose-specific secret, versioned rotation with dual lookups under controlled migration to avoid double registration. Historical/renewed passport remains linked, no destructive rekey. Duplicate lookup never authorizes a new contact.
- Before passport confirmed, `applications.student_id` null and no `sheet_rows` or student Drive folder. On confirmation, create/associate student + passport identity under one atomic PostgreSQL transaction with uniqueness, set confirmed nationality/locale, gate status and pending owner request plus admin outbox. No external write until admin approval; if conflict rollback and route to review. Only authorized app may commit; cross-user leak prevented.
- All FK references in document/requirement/confirmation/candidate rows must belong to same application; enforce at repository write/read boundaries (or composite constraints in migration). Each write verifies revision and fencing token; stale leases cannot mark saved. No `ON DELETE CASCADE` for permanent references without deliberate deletion workflow; delete in safe dependency order and respect shared objects.
- The unique source message maps one inbound attachment to one logical document. Additional front/back or page messages each have their own document record and are grouped by requirement links; one document may also have multiple parts when staff assembles them. Requirement completion needs accepted saved parts according to rule, not raw attachment count. Distinguish identical resend from legitimate multiple pages. Never infer parent/side solely from filename.
- Confirmation snapshot contains only selected values and document/part links, with version; each accepted confirmation maps to exactly one sync job (contact-only confirmation can use null document). Re-extraction increments document revision and invalidates old pending tokens. `student_fields` holds currently confirmed values; prior extracted or corrected values retained only per approved retention, and document confirmation snapshots support audit until cleanup. Field selection should not switch on OCR conflict automatically.
- Jobs and outbox are durable; provider calls outside transaction. `jobs` retry and leases must have upper bounds. No unrestricted error stack/raw provider body persisted. On restart reconcile pending jobs and external receipts.
- Use PostgreSQL transactions on one checked-out connection with parameterized `$1` placeholders. Lock required rows with `SELECT ... FOR UPDATE`; claim due jobs with `FOR UPDATE SKIP LOCKED` or atomic `UPDATE ... RETURNING`, and check fence/revision. Retry serialization failures/deadlocks with bounded jitter. To allocate a Sheets row, atomically increment the counter with `UPDATE ... RETURNING next_row - 1` and reserve within the same transaction. Validate initial row/capacity and unique constraints; update sheet grid capacity if required without breaking deterministic reservation.

### Operational invariants (V2 rules retained)

- Authorized administrator identity comes from `admin_principals`, verified signed Meta sender and allowlist. Atomically create `owner_assignment_requests` with gated application and outbox; release only after valid revision-bound approval. `owner_id` and `owner_approved_at` required for `PASSPORT_SYNCING` and subsequent saves; repository guards also verify `passport SAVED` before later document sync. Never dispatch a student message while `AWAITING_OWNER_APPROVAL` or `PASSPORT_SYNCING`; after approval, `AWAITING_PASSPORT` recovery permits only a fresh passport request/review, not later document processing; verify at outbox send, not just enqueue. Existing authorized records hydrate mappings and approved owner, then resume. No admin timeout fallback.
- Set `locale='bn'` only after confirmed nationality BGD; initial English, other nationality English, unknown must be resolved. Persist contact fields after gate, require mobile/email/present address for completion; estimated CF stored as derived with unverified status, blank if inputs missing.
- Use monotonic sequence and batch_generation for ordered review and batch-drain summary dedup; deferred review invalidates token and permits next, fresh code on return. Use outbox generation to reject stale checklist. Scheduled reminders unique per contact/application/72h slot, opt-in and gate recheck; no sensitive data in templates.
- NID `required_parts_json=['FRONT','BACK']` for each parent. Parents TRC part codes `FATHER`,`MOTHER` where applicable with staff reason for non-applicability; one file can contain both only if confirmed evidence supports both. `SAVED` counts only active accepted versions. On replacement, preserve previous Drive file in archive, update requirement links and Sheets only after verified new sync. Never supersede old valid version prematurely.
- Confirmed passport/form corrections and direct Sheet edits must not bypass identity uniqueness or admin assignment. Use encrypted conflict snapshots and audit author when known. For seven-day abandonment retain only minimal application/queue metadata and saved rows; remove expired temp objects, mark reupload needed and invalidate tokens. Do not delete unresolved sync originals without bounded approved hold/recovery review.

## 3. Checklist projection

Versioned rules seeded from PRD matrix; test all six combinations, counts are category-based. On revision, deactivate old active requirements and insert new version, re-evaluate accepted compatible document links explicitly. Keep old requirements for audit if retention permits.

Example progress query (does not count EXEMPT as physically received):

```sql
SELECT
  COUNT(*) FILTER (WHERE mandatory=1) AS mandatory_total,
  COUNT(*) FILTER (WHERE mandatory=1 AND status='SAVED') AS mandatory_saved,
  COUNT(*) FILTER (WHERE mandatory=1 AND status='EXEMPT') AS mandatory_exempt,
  COUNT(*) FILTER (WHERE mandatory=1 AND status <> 'SAVED') AS mandatory_missing,
  COUNT(*) FILTER (WHERE mandatory=0 AND status='SAVED') AS optional_saved
FROM requirements WHERE application_id=$1 AND active=1;
```

Use a separate query for missing/partial/pending names; label exemptions explicitly. `COMPLETE` requires no active unresolved mandatory slots and no required-field/sync conflict. For current mandatory rules no EXEMPT status satisfies completion; strict asylum visa and both NIDs must actually be saved. Parents TRC requires both applicable parents, with staff-documented applicability. No fake files. In PostgreSQL update progress after sync is verified; keep Sheets projection in sync per revision; do not infer completion from a stored percentage.

## 4. Google Sheets contract

One dedicated raw tab (suggest `Students`) with immutable `Student UUID` as stable row marker, one unique student/passport record. Staff-only restricted access. Passport number is stored in authorized sheet as text only if approved purpose requires it; protect system columns and structural changes; allow staff edits of designated fields, use filter views. Group headers below are proposed; map by a versioned header contract, no positional magic numbers. Owner must sign off on exact fields and existing spreadsheet migration. Write `RAW`, not `USER_ENTERED` (avoid formula injection), dates as ISO, missing as blank, IDs as text, URL values as plain strings.

| Group | Proposed headers in order |
|---|---|
| Internal | Student UUID, Profile Revision, Student ID (passport number), Passport Issuing Country |
| Routing | Owner, Current Country, Degree Type, Visa Type, WhatsApp Number |
| Identity | Given Names, Surname, Full Name, Date of Birth, Place of Birth, Nationality, Passport Issue Date, Passport Expiry Date, Permanent Address, Codice Fiscale, Codice Fiscale Status |
| Contact | Mobile Number, Email, Present Address |
| SSC | SSC GPA, SSC Grading Scale, SSC Passing Year, SSC Board/Institution |
| HSC | HSC GPA, HSC Grading Scale, HSC Passing Year, HSC Board/Institution |
| Bachelor | Bachelor GPA, Bachelor Grading Scale, Bachelor University, Bachelor Subject, Bachelor Passing Year |
| Language | Language Test Type, Overall Score, Listening, Reading, Writing, Speaking, Test Date, MOI Language, MOI Institution |
| Residence | Applicant TRC Type, TRC Issuing Country, TRC Expiry Date, Applicant Visa Type, Visa Expiry Date, Asylum Proof Present |
| Documents | Drive Folder URL, Passport URL, HSC Certificate URL, HSC Transcript URL, SSC Certificate URL, SSC Transcript URL, Father NID URL, Mother NID URL, Own Picture URL, CV URL, IELTS/Language URL, MOI URL, Recommendations URL(s), Awards URL(s), Job Experience URL(s), HSC Apostille URL, SSC Apostille URL, Bachelor Transcript URL, Bachelor Certificate URL, Bachelor Apostille URL, Applicant TRC URL(s), Applicant Visa URL(s), Parents TRC URL(s), House Contract URL, Asylum Application URL |
| Tracking | Mandatory Total, Mandatory Saved, Mandatory Exempt, Missing Mandatory, Pending Review, Missing Optional, Progress Percent, Application Status, Last Activity UTC, Last Sync UTC |

For multiple links in a cell use newline-separated plain Drive URLs or a separate restricted document index tab keyed by UUID/category/part; never expose public link sharing. Do not write NID numbers or asylum narratives by default. Fields inapplicable to degree are blank. Progress percentage uses received mandatory / total, with exemptions indicated separately. If denominators change, recompute. `Last Sync UTC` after actual verified sync. Store approved sheet revision snapshot in sync metadata only as necessary for retries, encrypted at rest.

### Row safety and reconciliation

- Reserve row index before any Sheets request; `Student UUID` empty or exact matching expected UUID must be confirmed. Reject unknown/non-empty row. Read header contract; missing/renamed columns stop sync with staff alert. Read back UUID, revision and expected values after write; record receipt. Never re-append on timeout. Higher revision means stale writer must not overwrite, retry with current projection. Drive ID receipt stored before attempting sheet projection. If Sheets fails, do not delete staged file or mark saved.
- For existing sheets import only with owner-approved mapping, deduplicate by passport and handle collisions with human review. Detect row movement, look up UUID and repair row mapping, or stop if ambiguous. Reconcile direct staff edits with encrypted last verified projection and PostgreSQL using three-way comparison. Import valid Sheet-only editable changes with `SHEETS_MANUAL` provenance and revision; protected/identity/major conflict -> `sheet_edit_conflicts` and review, not overwrite. Resolve via authorized CLI/staff procedure; no dashboard. Write targeted cells, preflight/readback, avoid simultaneous same-cell edits; Sheets does not offer atomic compare-and-swap.

## 5. Storage and cleanup

| Data | Location | Treatment |
|---|---|---|
| Temporary original, OCR text/results | private encrypted VPS storage | short retention; opaque paths; encryption; no public URLs |
| Workflow state, confirmations, candidate fields | PostgreSQL | encrypted sensitive values; limited access; delete when no longer needed |
| Confirmed document binary | Drive | restricted permanent folder; stable IDs and versions |
| Confirmed student summary | Sheets | restricted raw tab; one row, stable UUID |
| Duplicate registry, receipts | PostgreSQL | minimum necessary for correct resumption and dedup, lawful retention |

Run periodic orphan check PostgreSQL↔private VPS storage and expiry checks. Require verified Drive and Sheets receipts before deleting original; do not delete pending disputes/syncs. A scheduled orphan sweeper is a backstop, not a substitute for application cleanup. Abandoned temporary documents: 7 days since last authorized student activity, subject to retention approval. On expiry clear temporary originals/OCR and invalidate review tokens, mark affected docs EXPIRED/needs reupload without deleting saved records; bounded approved holds for unresolved syncs/disputes. Permanent files and replacement archive separate retention. PostgreSQL backups and VPS snapshots and provider operational copies must be accounted for. Deletion request covers PostgreSQL, VPS staging, Drive, Sheets and relevant provider data subject to legal retention; log minimal action without sensitive contents. Never claim deletion from all backups immediately.

## 6. Database tests

- Apply migrations to empty local/staging PostgreSQL; repeat migration via migration tracker; test FK/unique/check/JSONB constraints and restore from pg_dump.
- Simulate concurrent passport confirmation, folder reservation, row reservation, stale leases and duplicate inbound messages; one logical student/row/file.
- Test leading zeros, mixed case, Unicode names, same name/different passport, passport renewal and cross-country collisions.
- Test checklist six combinations, revision changes, multipart and optional behavior, exemption not counted as received.
- Simulate Drive success/Sheets response timeout, lost ACKs, row conflict, header edits and restart; no duplicate file or row, no early saved status.
- Test privacy boundaries: unlinked contact cannot read/confirm, other owner cannot access, HMAC values not raw IDs, redacted logs, cleanup does not remove unsynced originals.


## 7. PostgreSQL queue, concurrency and operations

The 28 domain tables above are independent of pg-boss internals. Use a separate `pgboss` schema managed only by the pinned library, plus versioned domain migrations. The existing `jobs` table is the application ledger keyed by deterministic `idempotency_key`. In one transaction insert inbox/domain changes and job record; after commit the dispatcher submits opaque IDs to pg-boss. If submission is ambiguous, republish safely: worker claims only eligible app job and uses the current lease/fence, so duplicate delivery is a no-op. `sync_jobs` captures per-document side effects; `outbox` remains authoritative for WhatsApp sends. Use a bounded recovery sweep, not endless resubmissions. Add migrations for dispatch metadata and due indexes if the implementation needs them, but preserve ledger semantics.

Example claim (parameterized; use database clock and lease token supplied by caller):

```sql
WITH candidate AS (
 SELECT id FROM jobs
 WHERE ((state IN ('QUEUED','RETRY') AND (next_attempt_at IS NULL OR next_attempt_at <= now()))
        OR (state='RUNNING' AND lease_until <= now()))
       AND attempt_count < $1
 ORDER BY created_at, id
 LIMIT 1 FOR UPDATE SKIP LOCKED
)
UPDATE jobs j SET state='RUNNING', lease_token=$2,
 lease_until=now() + ($3::integer * interval '1 second'),
 attempt_count=j.attempt_count+1, updated_at=now()
FROM candidate c WHERE j.id=c.id RETURNING j.*;
```

If pg-boss delivers a specific job, restrict candidate to that job ID; scheduler-only sweeps may claim other due rows. All checkpoints use matching lease token/revision; heartbeat extends safe lease, late results cannot mutate current state. Check and fence expired/revoked lease before issuing new side effects; external APIs cannot enforce our fence, so readback/idempotency remains necessary. Use per-student serialization, per-sheet allocator row lock, stable lock ordering, no transaction over OCR/Drive/Sheets network I/O. Queue and job recovery must mark exhausted work DEAD/staff-review, never silently drop. Handle stale `SENDING` outbox as UNKNOWN with controlled reconciliation, not blind resend.

Use separate roles for migrations/pg-boss setup and least-privilege runtime access; limit connection pools (proposed API 5, worker 5, pg-boss pool budget and scheduler sized within tested max), enable SCRAM authentication, private Docker network only, TLS if remote. Store encryption/HMAC keys outside database/backup; backups encrypted and restore tested. PostgreSQL migration syntax is proposed; actual PostgreSQL execution and pg-boss integration tests are mandatory before deployment. There is no live D1 migration: V2 was a design, not a deployed system. If existing data is discovered, stop and obtain an approved export/import and reconciliation plan.

**V3 blueprint validation:** All 28 original domain table names and references were preserved. A compatibility-only SQLite smoke test of the translated DDL (PostgreSQL types/JSONB expressions replaced for the test) passed integrity and foreign-key checks. This does not exercise PostgreSQL or pg-boss. A PostgreSQL runtime was unavailable in the authoring environment; attempting to install a local PostgreSQL-compatible test engine failed due to package-registry DNS/network access. Run the actual PostgreSQL migration, concurrency and queue tests in Phase 1.
