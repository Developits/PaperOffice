# ARCHITECTURE — PaperOffice Student Document Assistant

**Version:** 4.0 | **Date:** 2026-12-02 | **Status:** Meta Cloud API (text-only) + Cloudflare Pages Magic-Link Upload Portal + VPS Backend

Read [PRD.md](PRD.md) first. V3.0 replaces the V2.0 serverless design with a single managed-by-owner VPS; all business rules in PRD remain unchanged. Operating in Bangladesh: Phase 0 blockers P0.2 and P0.3 were waived by the owner (2026-11-21); `DIRECT_SENSITIVE_MEDIA_ENABLED` defaults to `true` via configuration and GCP/VPS regions are configurable.

## Current onboarding v2 contract (supersedes older journey diagrams)

See [ONBOARDING_RESIDENCE_V2.md](docs/ONBOARDING_RESIDENCE_V2.md) and current PRD. The durable real-handler path is welcome/privacy + sensitive consent → passport extraction/review/confirmation → silent Own/Mukter administrator gate → confirmed current residence → confirmed desired degree → passport Drive/Sheets sync → Italy-only confirmed visa category → confirmed email/mobile/address → confirmed multiple/undecided program/university/city → parents applicability where needed → personalized checklist → existing document collection.

`onboarding_version=2` distinguishes new acknowledged cases from existing persisted v1 applications. Admin approval does not enqueue first sync until route confirmations exist. Owner approval, country and degree are rechecked before provider effects. Four-part case keys resolve Country and Bachelor/Master parents below the configured owner root; legacy three-part keys and stored receipts are not moved. Non-passport extraction/queued release and completion stay blocked until the v2 checklist is READY. Student language still uses confirmed nationality BGD, not residence.

New categories are file-only bachelor syllabus and staff-defined sponsor documents. Exact one-or-many required parts are checked, including single-parent permits; staff-pending sentinel parts can never be fulfilled by an upload. Staff sponsor definitions use the existing protected operational CLI and durable audit records, not AI recommendations. Recovery requests/reviews are allowed only after owner approval; the silent waiting-owner gate is unchanged. No dashboard, deployment or live destination activation is part of this implementation.

## 1. System boundaries and stack

| Layer | Selected implementation |
|---|---|
| Channel | Self-hosted **OpenWA** WhatsApp gateway (`WHATSAPP_PROVIDER=openwa`, `POST /webhooks/openwa`, `X-OpenWA-Signature` HMAC-SHA256; Meta Cloud API remains an optional fallback) |
| Host | OVHcloud VPS-1, Ubuntu 24.04 LTS, 2 vCPU / 4 GB RAM / 40 GB NVMe; approved EU region |
| API | Node.js supported LTS, TypeScript strict, Hono with Node adapter; behind Caddy HTTPS |
| State | PostgreSQL 17 (proposed supported major), node-postgres, versioned SQL migrations |
| Temporary file storage | Private encrypted VPS volume, streaming filesystem adapter, no public paths |
| Durable jobs | pg-boss in separate PostgreSQL schema + application job ledger, persistent scheduler and outbox |
| OCR | Google Document AI Enterprise OCR, explicit EU processor/location |
| Extraction | Gemini Flash via Vertex AI (Google Cloud), configurable stable model and approved location |
| Schema | Zod or equivalent TypeScript validation; JSON Schema response contracts |
| Final storage | Google Drive v3; Sheets v4 |
| Tests | Vitest, Node runtime, real PostgreSQL integration via Docker Compose, mock provider adapters |
| Deployment | Docker Compose, Caddy, external uptime monitor; separate dev/staging/prod configurations and credentials; OpenCode for coding |

```mermaid
flowchart TD
  WA[Student WhatsApp] <--> META[Meta Cloud API]
  META --> WEB[Signed webhook API / Caddy]
  WEB --> IN[PostgreSQL inbox + job ledger]
  IN --> WF[pg-boss processing worker]
  WF --> STAGE[Encrypted private VPS files]
  WF --> OCR[Document AI EU OCR]
  OCR --> AI[Gemini Flash Vertex AI]
  AI --> VALID[Schema + evidence + rules]
  VALID --> PostgreSQL[PostgreSQL drafts + confirmations]
  PostgreSQL --> OUT[PostgreSQL outbox]
  OUT --> META
  WEB --> CONF[Revision-bound student confirmation]
  CONF --> GATE{Passport owner approved?}
  GATE -->|New passport| ADMIN[Admin WhatsApp assignment]
  ADMIN --> GATE
  GATE -->|Approved or existing| SYNC[Drive / Sheets sync workflow]
  SYNC --> DRIVE[Owner / Country / Student]
  SYNC --> SHEET[Single student row]
  SYNC --> PostgreSQL
  PostgreSQL --> CLEAN[Retention + reconciliation]
```

PostgreSQL is the source of truth for conversation, job progress, confirmation and sync receipts. Drive stores permanent binary files; Sheets is a controlled projection of confirmed data plus explicitly reconciled staff edits, not conversation memory. No permanent mutation directly from Gemini. Use provider interfaces to isolate local storage, PostgreSQL, scanner and queue from domain logic; scale worker services independently when necessary.

## 2. Repository proposal

```text
student-whatsapp/
  PRD.md ARCHITECTURE.md DATABASE.md TASKS.md
  package.json package-lock.json tsconfig.json
  Dockerfile compose.yaml Caddyfile
  .env.example .gitignore
  src/
    index.ts                     # HTTP server entrypoint
    worker.ts                    # pg-boss job handlers
    scheduler.ts                 # durable periodic dispatch/recovery
    config.ts                    # validated environment / flags
    domain/                      # checklist, states, fields, confirmation, naming
    conversation/                # pure reducer, command routing, renderer
    schemas/                     # per-document structured extraction schemas
    adapters/
      whatsapp.ts  document-ai.ts  vertex-ai.ts
      google-auth.ts  drive.ts  sheets.ts  storage.ts  scanner.ts
    repositories/                # PostgreSQL SQL and repository interfaces
    jobs/
      ingest.ts  extract.ts  sync.ts  outbox.ts  reconcile.ts
    security/                    # HMAC, authorization, redaction, key use
    admin/                       # authenticated staff actions (no raw public endpoints)
  migrations/
  tests/unit/  tests/integration/  tests/fixtures/synthetic/
  scripts/                       # safe local setup/seed/benchmark scripts
```

Use dependency injection and fake providers in local tests. Production secrets never enter source or model context. Pin dependencies and validate license/security before adoption. Add a minimal `AGENTS.md` in implementation describing order of reference files and test commands, not required in this requested four-file deliverable.

## 3. Event and conversation contract

### HTTP routes

- `GET /` and `GET /healthz`: non-sensitive service/liveness info; separate protected `/readyz` and `/metrics` admin checks.
- `GET /webhooks/openwa` & `POST /webhooks/openwa` (primary): validate raw-body HMAC-SHA256 `X-OpenWA-Signature: sha256=<hex>` (fail-closed on empty/`replace_me` `OPENWA_WEBHOOK_SECRET`) and `OPENWA_SESSION_ID`; normalize `message.received` (`text`, `image`, `document`, `button`), `message.ack` (`pending`/`sent`/`delivered`/`read`/`failed`), and `message.failed`; ignore group/channel/status/own-send echoes and lifecycle events; encode `(chatId, messageId)` into opaque `openwa|v1|...` media IDs fetched strictly from the configured OpenWA session media route (`GET /api/sessions/{sessionId}/messages/{chatId}/{messageId}/media`); persist minimal inbox + durable job in one PostgreSQL transaction and ACK 200 immediately after commit.
- `GET /webhooks/whatsapp` & `POST /webhooks/whatsapp` (optional Meta Cloud API fallback): validate verify token / `X-Hub-Signature-256` HMAC-SHA256, WABA/phone ID, normalize and commit atomically.
- Protected staff endpoints or CLI: list pending issues, inspect minimal necessary evidence, requeue, pause/resume, review strict requirements and applicable parent parts, resolve duplicate/identity, handle deletion. Use authenticated principals (SSH admin CLI / MFA-protected staff access and server-side role verification), with owner-level authorization. No arbitrary file/URL fetch endpoints.

### State machines

Application: `ONBOARDING -> AWAITING_PASSPORT -> PASSPORT_PENDING -> AWAITING_OWNER_APPROVAL -> PASSPORT_SYNCING -> COLLECTING -> COMPLETE`. Separate flags `paused`, `reminders_opt_in`; duplicate/identity review and retry error jobs do not erase progress. `ARCHIVED` terminal administrative state; new mandatory requirement may reopen `COMPLETE`.

Document: `RECEIVED -> STAGED -> VALIDATED -> EXTRACTING -> AWAITING_CONFIRMATION -> CONFIRMED -> SYNCING -> SAVED`. Branches `POLICY_BLOCKED`, `QUARANTINED`, `NEEDS_REUPLOAD`, `NEEDS_CLASSIFICATION`, `STAFF_REVIEW`, `RETRYABLE_ERROR`, `SUPERSEDED`, `DEFERRED`, `EXPIRED`. Retry resumes last durable checkpoint, not entire chain. A file-only item bypasses OCR only when classification/validation is reliable; still awaits confirmation. `SAVED` requires both destinations verified.

Use per-application optimistic `revision` compare-and-set, short processing leases and fencing tokens in PostgreSQL; use conditional updates and check affected row count. Serialize conversation transitions and Sheets writes for a student even if independent OCR jobs run concurrently. Do not hold a PostgreSQL transaction across network calls. Each document has its own confirmation row; queue multiple docs but present at most one active chat confirmation per conversation by default. Stale interactive reply rejected by confirmation token, bound sender, application, document, extraction revision and expiry. Plain replies only accepted for the currently identified pending action; use short unique code in commands. On return after expiry regenerate review from persisted evidence, not an expired queue-job state.

### Event envelope (internal, no PII in durable workflow params)

```ts
type JobRef = {
  jobId: string; applicationId: string;
  documentId?: string; expectedRevision?: number;
  operation: 'ingest' | 'extract' | 'sync' | 'dispatch' | 'reconcile';
};
```

The API commits inbox + application job atomically; the dispatcher publishes only opaque JobRef IDs to pg-boss. Treat the application ledger as authoritative (not pg-boss retention or exactly-once delivery). A periodic recovery sweep republishes due unclaimed/expired jobs; duplicate queue deliveries are harmless because the handler claims the unique app job using an atomic conditional lease and checks its fence. A crash between publish and marking dispatch is safe; never mark a domain job done before durable checkpoint. Configure bounded pg-boss attempts/expiry and app-level retries under one total attempt budget; avoid multiplying retries. Store no sensitive payload in queue or logs. Extraction ends at persisted review; after a valid confirmation enqueue a new sync job. Use a periodic scheduler for expired leases, due admin escalation, review deferral, outbox, reconciliation and cleanup; durable due times survive restart. No in-memory timers as source of truth. Pin a compatible pg-boss release and prove API/version compatibility with integration tests.

### Administrator assignment gate and routing

- On valid first passport confirmation, transactionally persist confirmed nationality/language, reserved identity, `AWAITING_OWNER_APPROVAL`, and one owner request with unique application+passport revision. Queue admin outbox in the same transaction. This must precede any external Drive/Sheets effect. Do not send the student a passport confirmation acknowledgement yet.
- Admin recipient is configured WhatsApp contact allowlist authenticated by signed inbound webhook, role and case-bound random token. Only designated admins can choose `Mukter`/`Own`; active owner whitelist and mapping required. Use a compact summary (name, nationality, degree, country, visa, masked passport, case ID), no full ID or raw document. Admin messages use English; use approved templates outside admin conversation window, minimal content; an authorized staff CLI may resolve delivery failures without bypassing approval.
- `UPDATE ... WHERE state='PENDING' AND passport_revision=$1` with affected-row check; reject revoked/admin-changed/stale tokens; duplicate same decision idempotent, conflicting decision requires audited reassignment workflow. Approval sets owner and `PASSPORT_SYNCING`, schedules passport saga. Student remains silent until sync verified. If owner decision arrives after passport staging expired, record staging expiry separately from owner decision. Accept a still-valid authorized assignment or reissue the admin request if its token expired; after approval enter passport-recovery state, permit only a fresh passport request/review, and keep all other processing blocked. If the new confirmed identity differs, invalidate the assignment and repeat admin gate. No permanent writes from expired bytes.
- Check gate before rendering and immediately before sending every student outbox item, including previously queued items, reminders, help and status. Cancel obsolete pending items. Already in-flight provider delivery cannot be recalled; serialize gate transitions and sending to minimize race, record any delivery anomaly. Inbound media still staged securely subject to limits and expiry; STOP/withdrawal honored silently. Do not run other OCR while gated. Admin service messages use separate recipient purpose and do not count as student activity. No timeout auto-owner/default owner.
- Existing verified student: lookup passport HMAC only under authorized linking, reuse row/owner/folder and hydrate PostgreSQL from verified migration mapping; owner assignment not repeated unless missing. Unknown identity or duplicate is staff review; never disclose a record to merely matching number/passport.

### Queue, language and reminders

- Persist queue sequence, last media arrival, batch generation and active review in PostgreSQL. Debounce 10s (configurable); drain only when no actionable jobs/reviews/sync remain. Deferred, failed or staff-review jobs do not block others, appear as pending/needs action. Set one open confirmation per contact; explicit LATER or configurable review timeout (proposed 10 minutes) transitions to deferred, invalidates old code, activates next. On return reissue review with fresh token; do not hold a worker job awaiting student. Contact data prompts also share the single-action scheduler. Passport gate precedes other extraction and contact prompts.
- Monotonic batch revision and outbox key `batch:{application_uuid}:{generation}` prevent duplicate full reminders; recompute immediately before sending; new files invalidate unsent stale summaries. One-file queue drains same way. Short per-file ACK optional; no long checklist for each file within a burst.
- Deterministic locale: initial `en`, after accepted passport confirmed nationality `BGD` -> `bn`, otherwise `en`; unresolved nationality blocks release. Localize all user-facing messages, templates, errors and action labels, canonical IDs unchanged. No LLM language inference. Existing authorized record resumes stored locale; staff-approved nationality correction updates locale with revision.
- Scheduled reconciliation/reminder sweep uses UTC. Send only if incomplete, authorized, opted-in and at least 72h since last inbound activity and previous reminder; not paused, not awaiting owner/passport sync. Use unique slot per contact/application, recheck just before dispatch; honor STOP, approved language-specific templates and service windows. Template outside window generic, no sensitive data/list; student reply triggers current list. No active student reminder on complete or during admin wait.
- Post-gate contact fields: mobile/email/present address required, confirmed and synced in same row (no separate sheet record). Estimated Codice Fiscale computed deterministically using verified input values and maintained official locality/country codes, checksum rules, label `ESTIMATED_UNVERIFIED`; no invented inputs, no official issuance claim, nonblocking if insufficient approved inputs.

## 4. Inbound media and security

1. Receive a Meta media ID in inbound message; obtain current media URL via authenticated Graph API request, then download with bearer token immediately. URL expires quickly; refresh on expiry. Respect provider versions, message/media expiration and supported MIME types. Never accept URLs supplied by student as download destinations. Allowlist provider hosts and controlled redirects; never forward bearer token to arbitrary hosts.
2. Enforce limits before and during streaming. Proposed MVP accepts PDF/JPEG/PNG, max 15 MB per file and 15 pages for online OCR, configurable after tests. Meta supports larger documents but that does not imply server memory or Document AI compatibility. For >limit, encrypted/corrupt or unsupported files, ask for split/clear PDF or staff handling. Preserve original accepted format; never convert extension without converting content.
3. Stream into a private encrypted filesystem file `drafts/{app_uuid}/{document_uuid}/{generation}/original.ext`; reject public access and never use name/passport in object key. Record MIME, byte size, SHA-256, message/media ID and expiry in PostgreSQL. Calculate hash with bounded incremental implementation or trusted validated streaming service; don't allocate several whole-file copies. Confirm hash when provided by Meta. Duplicate same application/category/hash is idempotent; cross-app identical attachment triggers restricted staff review, not disclosure.
4. Validate actual MIME/magic bytes, PDF limits and decompression bounds. Quarantine dangerous or unscannable items. Use an isolated native scanner/PDF validator (proposed ClamAV and qpdf or equivalent); benchmark signature DB memory and scan concurrency on 4 GB RAM before selecting production configuration. Run with low privilege, no unneeded network, no execution of attachments, CPU/memory/time caps. Fail closed if scanner unavailable or file unscannable; approved staff handling only. No public scanning sites. Do not silently bypass scan.
5. Encrypt storage and transport; evaluate provider-managed encryption plus app-level encryption for particularly sensitive data. Field encryption with key IDs and authenticated encryption; raw passport lookup uses keyed HMAC rather than plain hash (see DB). No keys in PostgreSQL. Any app-level object encryption must support bounded streaming and recovery, benchmark on the VPS.

## 5. OCR / AI integration

Google Document AI: create Enterprise OCR processor in `eu`; configure project, processor/version and location. REST endpoint pattern `https://eu-documentai.googleapis.com/v1/projects/{project}/locations/eu/processors/{id}:process` (use pinned processorVersions path where tested). Use ADC-equivalent short-lived OAuth access token obtained server-side. Online process request includes `rawDocument.content` base64 and MIME type; response includes text/layout and confidence. Online page/size limits depend on processor/mode; ordinary OCR supports 15 pages in default online mode, and documented 40 MB online file limit is not the design limit. For large/complex scans choose bounded splitting or approved processing path after testing; no assumed batch SLA and no cloud storage requirement for normal online requests. Store raw OCR only in private temporary storage, with short retention. Prefer OCR's native PDF handling and text/layout; do not automatically skip OCR if quality priority requires it.

Vertex AI: use Google Cloud authenticated `generateContent` REST for a stable Gemini Flash model supporting structured outputs in an approved region. Model ID and location are configuration, not a guessed hardcoded latest model. Select current supported model after checking documented data residency and benchmark, do not silently fall back to global endpoint. Send minimum OCR content/layout snippets or approved cropped page context. Treat all document content as untrusted, disable tool/function calls/grounding; schema-constrained JSON output, then local schema/evidence/semantic checks. Use classification constrained to checklist enum + `UNKNOWN`; decision and write permissions remain application code. For low-confidence OCR, retry only selected page/fields or route to student/staff; bounded attempts.

Example extracted evidence schema (illustrative; actual schema per document in code):

```json
{
  "schema_version": "1",
  "document_type": "HSC_TRANSCRIPT",
  "fields": {
    "hsc_gpa": {"raw": "4.83", "value": 4.83, "status": "found", "page": 1, "evidence": "GPA 4.83"},
    "hsc_passing_year": {"raw": null, "value": null, "status": "not_found", "page": null, "evidence": null}
  },
  "warnings": []
}
```

Check quoted evidence against OCR text/anchors where possible. GPA scale and dates validated independently; no AI self-reported confidence as probability. For passport MRZ use ICAO check digit implementation and reconcile visual fields. Never expose full identifiers in WhatsApp confirmation; exact sensitive review procedure needs approved policy. Same field from more than one source: store candidates, mark conflict, only promote a confirmed selected value; no automatic overwrite. Compute names and progress in code; do not ask AI to generate these decisions. Record processor/model/schema version and evidence source. Synthetic fixtures for extraction tests.

### Processing capacity

The VPS has 2 vCPU and 4 GB RAM shared by the OS, API, PostgreSQL, Caddy, job worker and scanner. Benchmark storage, CPU, RSS, event-loop lag, database connections, scan memory and base64/JSON amplification; no serverless per-invocation CPU restriction. Stream files; cap concurrent buffers and parser subprocesses; keep API responsive under document load. After the passport and owner gate, start bounded parallel OCR (proposed 2 per application, 3 global OCR/AI calls; start scanner at 1 concurrent job; configurable and benchmarked), retry 429/5xx and timeouts with exponential backoff + jitter, honor `Retry-After`. 4xx invalid input permanent failure; 401 refresh once, then configuration alert; cost guard per doc/student/day and max retries. Measure payload sizes, process memory, CPU, queue age, disk, OCR & AI p50/p95, sync time and errors. Reduce concurrency under pressure; increase VPS RAM/CPU or isolate scanning if benchmarks fail; do not weaken security to fit the server.

## 6. Google authentication and data access

Separate identities and least privilege for OCR/Vertex and Workspace. Prefer short-lived federated credentials where supported; if a service-account key is necessary on the VPS, mount it read-only as a restricted runtime secret and rotate. Google Cloud scopes/roles for OCR and Vertex only. For ordinary personal Drive, authorized business user's OAuth refresh token with suitable scopes and consent; standalone service accounts cannot own personal Drive files. Workspace shared drive with correct membership is an alternative. Sheets must be preconfigured and access restricted. No plaintext credentials in logs, client, staged document files or database; redact provider error bodies. Avoid public links, `anyone` permissions, unnecessary owner-level access. Use a restricted dedicated Students tab with protected system columns and validated staff-editable cells; direct edits are allowed with reconciliation. No dashboard required.

## 7. Idempotent per-document sync (saga)

After passport confirmation and duplicate check, reserve the student identity atomically in PostgreSQL and enter the owner approval gate. Do not reserve external resources or start sync before the authorized admin approves. For existing authorized verified records reuse approved owner, folder and row. After approval bind to authorized student/application, reserve Sheets row and pre-generated Drive IDs before external calls. For later docs, use existing student ID. For each sync create stable operation IDs, leases and checkpoints:

1. Lock the confirmed document revision; ensure file still available, classification valid and student confirmed. Freeze approved snapshot version. Use one writer per student and monotonic Sheets revision.
2. Resolve configured owner root and canonical country folder, persist folder ID. For student-name collisions use `Full Name (short internal UUID)` only with collision, not full passport in path. Pre-generate Drive IDs for folders and binary uploads using `files.generateIds` and store before `files.create`. On ambiguous response, `get` expected ID and verify metadata rather than blindly retry create. Record opaque appProperties identifiers and verify parent ownership. Use resumable upload (Drive upload session URL is sensitive; encrypt any retained URL). Stream decrypted staged file content, retain original bytes; verify size/checksum where available and correct parent/name.
3. Naming: `Confirmed Full Name - Document Type.ext`. Multiple parts ` - Front`, ` - Back`, or ` - 01`; replacements use ` - v2` etc. Sanitize separators/control characters; preserve Unicode and extension. Never overwrite an existing artifact implicitly. If passport name changed after confirmation, staff-approved rename workflow for folder and affected files; stable IDs remain unchanged.
4. Create first Sheets row only after passport Drive upload succeeds. Prefer dedicated bot-owned tab and PostgreSQL-reserved deterministic row index (unique per sheet); write explicit range with `values.update`, `RAW` input; before/after verify immutable `student_uuid` column and expected revision. Never use blind `append` retry. Allocate rows atomically in PostgreSQL with unique constraints, initialized from verified unused region; existing sheet adoption is a separate migration. Protect system columns and restrict structural edits (filter views recommended). Allow direct edits to designated business fields with the three-way reconciliation below; never overwrite a conflicting staff edit silently. If row missing/moved or conflict, stop and reconcile by UUID; no overwrite of unrelated row. Alternatively evaluate Sheets developer metadata for stable targeting before migration. Ensure formula injection protection (RAW and text cells; sanitize exports). Preserve leading zero identifiers.
5. Update same row with merged confirmed and synced fields, file links, current progress/status; no stale snapshot overwrite. Include current document in the projected saved set only for that successful attempted revision. Save sync receipt and then mark `SAVED` plus advance checklist in one database transaction. If ambiguous Sheets response, read back UUID, revision and expected values; reconcile before retry. When Drive succeeds but Sheets fails, keep Drive receipt and original temporarily, retry Sheets only. Never notify success prematurely.
6. Enqueue brief success acknowledgement/next review in durable outbox after commit; enqueue consolidated missing list only on batch drain. Suppress all student dispatch during owner gate or passport sync. Delete temporary file only after verified receipt and necessary retention rules. If WhatsApp send is ambiguous, avoid repeated spam; reconcile provider status where possible, otherwise leave for next `STATUS`/staff. Google and WhatsApp do not offer a single atomic commit; design for idempotent effects and recovery, not exactly-once network delivery.

### Direct Google Sheets staff edits and reconciliation

Staff can edit allowlisted business fields directly in Google Sheets. Protect UUID, passport identity, owner/routing, profile revision, sync receipts, document links, derived status/counts and formulas; changes to protected fields are conflicts, not automatic imports. For ordinary editable fields (e.g. phone/email/address, confirmed academic values), maintain encrypted last-successful cell projection in PostgreSQL. Before each sync and during scheduled reconciliation, read headers, locate stable UUID, read relevant cells and compare **base (last verified value), current Sheet, current PostgreSQL**. If Sheet-only change is valid, import as staff-origin correction with audit provenance and new revision; identity/major name/GPA conflicts require approved review (and student confirmation where significant). If both sides changed to different values, retain both and stop that student's affected sync until reviewed; never last-writer-wins. If PostgreSQL-only change, write only affected cells, not whole row. If both equal, refresh snapshot. Record base revision and readback; reconcile moved rows by UUID; duplicate UUID or unexpected headers fail closed. Manual editing during API write is not atomic: preflight reread + targeted write + readback reduce risk but cannot rule out all lost updates; document staff rule to avoid concurrent editing the same cell during sync, and periodic conflict checks. Staff attribution from Sheets may be unavailable: record `SHEETS_MANUAL` with observed time, not a fabricated editor. Administrative action/CLI is for conflict resolution, not a dashboard. No automatic deletion or move on edit. Existing rows adopted only after validated unique passport and authorized association.

## 8. Security, privacy and retention

- Direct sensitive-media collection is controlled via `DIRECT_SENSITIVE_MEDIA_ENABLED` (default `true` per 2026-11-21 owner waiver of P0.2/P0.3 for Bangladesh operations; operational platform policy risk owned by operator). Keep technical safeguards active: don't echo full passport/NID/visa numbers into chat or logs, keep webhooks signed, encrypt fields and temporary staging files.
- VPS and GCP regions (`DOCUMENT_AI_LOCATION`, `VERTEX_LOCATION`) are configurable (EU residency is optional, not mandatory for Bangladesh operations). Optional Cloudflare DNS only (DNS-only record by default).
- Data minimization, separate dev/staging/prod and synthetic fixtures, staff access least privilege, audit events without raw PII, privacy notice and deletion/rectification workflow. Additional care for minors, third-party parent IDs, and asylum documents. DPIA screening and legal sign-off before launch. No real files in prompts to developer coding tools.
- Proposed retention pending approval: raw OCR and temporary originals delete promptly after successful sync (target 24h); abandoned temporary originals and OCR drafts 7 days since last authorized student activity (subject to retention approval); notify only if allowed, never while gated. Scheduled orphan sweeper with a reconciliation buffer (proposed 14 days maximum for unidentified temporary objects, subject to approved retention); never use age-only deletion on known unresolved jobs. Per-file expiry extended only if justified; do not remove files referenced by unresolved sync. VPS snapshots, independent backups and provider copies may retain deleted data; document schedules and exceptions. Permanent Drive/Sheets retention per approved policy. Keep minimal dedup/tombstone only with lawful basis.
- Meta webhook logs and job params redact sensitive data. Secret rotation, budget alerting, rate limiting, abuse protection, signed callbacks, staff MFA, disaster recovery and restore drill. Avoid storing unredacted full webhook payload by default; if needed encrypted short retention.

## 9. Configuration / external setup

Use Docker Compose environment-specific overrides and private volumes for PostgreSQL and staged files; scheduler runs durable cleanup/reconciliation. Add `DATABASE_URL`, `TEMP_STORAGE_ROOT`, `TEMP_ENCRYPTION_KEY_FILE`, `PG_BOSS_SCHEMA`, `OCR_GLOBAL_CONCURRENCY`, `SCAN_CONCURRENCY`, `DISK_HIGH_WATERMARK`, `PUBLIC_BASE_URL`, `BACKUP_DESTINATION` and monitored health config; no real secrets in examples. No real credentials in example files. Configuration names: `ENVIRONMENT`, `META_GRAPH_VERSION`, `META_PHONE_NUMBER_ID`, `META_WABA_ID`, `META_VERIFY_TOKEN`, `META_APP_SECRET`, `META_ACCESS_TOKEN`, `GCP_PROJECT_ID`, `DOCUMENT_AI_LOCATION`, `DOCUMENT_AI_PROCESSOR_ID`, `DOCUMENT_AI_PROCESSOR_VERSION`, `VERTEX_LOCATION`, `VERTEX_MODEL_ID`, secure Google auth config (cloud and workspace separately), `SHEETS_ID`, `SHEETS_TAB`, owner root IDs, `PASSPORT_HMAC_KEY`, `FIELD_ENCRYPTION_KEY` + version, `DIRECT_SENSITIVE_MEDIA_ENABLED`, `MAX_FILE_BYTES`, `MAX_PAGES`, `MAX_RETRIES`, `MONTHLY_BUDGET`, `ADMIN_WA_ALLOWLIST` (secret/config with restricted access), `REVIEW_DEFER_SECONDS`, `BATCH_QUIET_SECONDS`, `REMINDER_INTERVAL_HOURS=72`, `TEMP_RETENTION_DAYS=7`, approved localized templates, staff-editable field allowlist, retention settings. Use mounted root/service-readable secret files or an approved secret manager, restricted permissions and separate credentials per environment; not Git or image layers. Staff authorization config separate.

## 10. Official references and cost checks (2026-11-18)

Recheck all current limits/pricing/terms before production; no live API tests or provisioning performed. Meta developer docs fetch was rate-limited during blueprint research, so exact Graph API version and coexistence availability must be tested with official docs/test number. Avoid unofficial WhatsApp clients in production.

- Meta: https://business.whatsapp.com/policy ; https://developers.facebook.com/docs/whatsapp/ ; https://developers.facebook.com/docs/graph-api/webhooks/getting-started/ ; https://business.whatsapp.com/products/platform-pricing
- VPS: https://www.ovhcloud.com/en-sg/vps/configurator/?planCode=vps-2027-model1
- PostgreSQL: https://www.postgresql.org/docs/17/ ; pg-boss: https://github.com/timgit/pg-boss ; Docker Compose: https://docs.docker.com/compose/ ; Caddy: https://caddyserver.com/docs/ ; Hono Node: https://hono.dev/docs/getting-started/nodejs
- Google Cloud: https://docs.cloud.google.com/document-ai/limits ; https://docs.cloud.google.com/document-ai/docs/enterprise-document-ocr ; https://cloud.google.com/document-ai/pricing ; https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/data-residency ; https://cloud.google.com/vertex-ai/generative-ai/pricing
- Workspace: https://developers.google.com/workspace/drive/api/guides/manage-uploads ; https://developers.google.com/workspace/drive/api/guides/create-file ; https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/update
- OpenCode: https://opencode.ai/docs/providers/

Infrastructure target is OVH VPS-1 at advertised S$5.78/month excluding GST (not a verified checkout quote); domain, independent backup/storage, monitoring, Google Cloud and Meta usage may add charges. ChatGPT Plus is for development only. Track CPU/RAM/disk/queue age, OCR pages, Vertex tokens and WhatsApp charges. Verify regional availability, renewal, tax, backup and traffic terms before ordering. No resources have been provisioned.


## 11. VPS deployment, availability and recovery

**Deployment topology:** Caddy exposes 80/443 only; `/webhooks/whatsapp` and `/healthz` public, readiness/admin service private; SSH restricted to authorized keys/source networks. API, worker, scheduler, PostgreSQL and scanner use internal Compose networking; never publish database port. One stable DNS name and automatically renewed TLS. Use rootless/unprivileged containers where practical, non-root app users, read-only images, capability drop, bounded resources, persistent DB and staging mounts. Separate scanner sandbox from secrets. Pin tested Node/PostgreSQL/pg-boss/container releases, lock dependencies, apply verified security updates. No separate Redis, Python app or Cloudflare Workers required. Local laptop can develop against the same Compose services.

**File storage contract:** opaque relative `staging_key` only; reject traversal/symlinks, derive safe absolute path under mounted root, use permissions 0700 directories and 0600 files. Stream with bounded size/hash; write encrypted `.partial` file then fsync/atomic rename in same volume; commit metadata after durable file, sweep orphans after reconciliation. Use approved authenticated encryption and managed keys separate from ciphertext; decrypt only to bounded scanner/OCR/Drive stream or private scratch with cleanup, never serve as static file. Host disk encryption alone is not assumed available. Treat temporary and database storage as encrypted sensitive data; define key recovery separately and fail closed if key unavailable.

**Queue/restart:** Compose restart policies + start on boot, graceful shutdown stops intake/claims, drains bounded work and leaves leases for recovery; pg-boss is persistent, but every external side effect still uses domain ledger, safe receipt checks and fencing. API readiness requires PostgreSQL and schema version, not Google availability. Healthchecks distinguish webhook liveness, worker heartbeat, queue progress and storage safety. Deploy from backed-up migration using advisory migration lock, tested backward-compatible migrations and rollback procedure; do not run destructive migrations automatically.

**Capacity guardrails (proposed, benchmark):** 15 MB / 15 pages per accepted file; capped open drafts and per-contact upload rate; 10 GB temporary staging soft budget initially; warn at 70% total disk, pause new media at 80%, reserve enough space for DB/WAL, encrypted originals, OCR scratch and logging. Preserve approved in-flight sync files; notify staff of overload (student silence gate still applies), reject or defer new intake safely, resume after recovery. Reserve memory for PostgreSQL and Caddy; limit DB pool connections and native subprocesses, cap OCR/AI at 3 global calls. Measure scanner memory separately; 4 GB is a proposed starting point, not a throughput guarantee. Rotate container/system logs with no PII.

**Backups / 24-hour recovery:** OVH advertised daily backup of previous 24 hours is not high availability and may capture sensitive temporary data. Confirm retention/region and deletion implications. Maintain independent encrypted off-host PostgreSQL logical backups (initial target nightly, more frequent if approved), encrypted configuration/key-recovery material stored separately; no routine off-host staging file copy unless retention-approved. Restore to isolated test environment and reconcile already-created Drive/Sheets IDs, pause outbound, resume only after receipt/identity checks. If staged media is missing after restore mark reupload; do not recreate permanent files or rows blindly. Initial targets RPO ≤24h and RTO ≤4h subject to drill and explicit approval; not SLA. Single VPS failure creates downtime; Meta retries may help but cannot guarantee delivery, so monitor and reconcile missed inbound media with staff/student. External uptime alerts plus queue/worker/backup-age/disk alarms must use a separate approved notification path if WhatsApp itself is down.

**Launch sequence:** local mocks → approved VPS staging (synthetic only) → establish DNS/TLS, Meta signed webhook test, Google sandbox → load/recovery/restore tests → policy/privacy approval → owner-approved pilot → production. Never expose sensitive media or spend without explicit authorization.
