# PaperOffice

**A WhatsApp-first student document collection assistant for admissions consultancies.**

PaperOffice helps Bachelor's and Master's applicants submit documents over days or weeks, review extracted information, and complete their application file. Confirmed documents go to Google Drive; confirmed details and progress update one Google Sheets row per student.

**There is no student upload website or portal.** WhatsApp is the intended student interface, Google Sheets is the initial staff interface, and a protected CLI supports operational exceptions.

> **Development snapshot — not a production-ready release.** Workflow tests, native-intake checks and controlled Google demonstrations cover different parts of the system; they do not establish an uninterrupted, deployed WhatsApp-to-Google student journey. Read [Current status](#current-status) and [TASKS.md](TASKS.md) before enabling live providers.

## Contents

- [What PaperOffice does](#what-paperoffice-does)
- [Student workflow](#student-workflow)
- [Architecture](#architecture)
- [Current status](#current-status)
- [Development quickstart](#development-quickstart)
- [Configuration and runtime modes](#configuration-and-runtime-modes)
- [Tests and verification](#tests-and-verification)
- [Existing students and legacy files](#existing-students-and-legacy-files)
- [Security and operations](#security-and-operations)
- [Repository guide](#repository-guide)
- [Contributing](#contributing)

## What PaperOffice does

- Builds admission checklists from degree, current location and applicable visa category.
- Collects the passport first, with privacy acknowledgement and sensitive-document consent.
- Uses Google Document AI for OCR and Gemini through Vertex AI for structured extraction, followed by local schema, evidence and semantic validation.
- Presents masked, revision-bound reviews that the student can correct and confirm.
- Requires an authorized administrator to assign the student to `Own` or `Mukter` before the first permanent save.
- Files confirmed documents and incrementally updates the same student record.
- Tracks required document parts, deferred reviews, staff conflicts and missing items.
- Supports English onboarding and Bangla messages after a confirmed `BGD` nationality; other nationalities remain in English.
- Includes durable jobs, outbox delivery, reconciliation, retention and backup tooling.

These are product capabilities represented in the code and specification, not a claim that every path is accepted for production. PaperOffice does **not** make admission decisions, provide visa/legal advice, certify document authenticity, or let the AI/student choose record ownership.

## Student workflow

```text
Privacy notice + consent
        |
Degree / location / visa -> applicable checklist
        |
Passport -> safety validation -> OCR + extraction
        |
Student reviews, edits and confirms the exact revision
        |
ADMIN OWNER GATE: Own or Mukter
(student remains silent; no permanent Google writes)
        |
Verified passport upload + first student row
        |
Language selection + contact details
        |
Remaining documents, in any order
  -> validate -> extract -> review -> confirm -> sync
        |
One consolidated missing list after the upload burst drains
        |
COMPLETE when mandatory parts and contact details are saved,
with no unresolved conflicts; optional documents can follow
```

### Rules that are not delegated to AI

- No document is permanently saved before its required confirmation.
- The first save also requires case-bound admin ownership approval. Student messages remain suppressed through the gate and initial passport sync.
- Both sides of both parents' NIDs are mandatory. Applicant Visa remains mandatory for asylum cases. Applicable parents' TRCs need individually verified parts.
- A queued, unreadable, unconfirmed or partially fulfilled item is not a saved requirement.
- Existing staff values must not be silently erased by missing OCR output; conflicting or protected Sheet edits require review.
- Reminders require opt-in, an incomplete eligible case and the configured inactivity interval (72 hours by default). `STOP` cancels reminders and withdraws sensitive-media consent; record deletion is a separate process.

For the full checklist matrix and exception rules, see [PRD.md](PRD.md).

## Architecture

```mermaid
flowchart TD
    Student[Student on WhatsApp] <--> Gateway[OpenWA gateway]
    Gateway <--> API[PaperOffice API / Hono]
    API --> DB[(PostgreSQL 17)]
    DB <--> Worker[pg-boss worker + application job ledger]
    Scheduler[Scheduler] --> DB
    Worker --> Scan[Isolated ClamAV + qpdf / image validation]
    Scan --> Stage[Encrypted temporary staging]
    Stage --> OCR[Google Document AI]
    OCR --> AI[Gemini / Vertex AI]
    AI --> Review[Validated draft + student review]
    Review --> DB
    DB --> Approval[Authorized admin approval]
    Approval --> Sync[Confirmed sync workflow]
    Sync --> Drive[Google Drive]
    Sync --> Sheets[Google Sheets]
    Worker --> Outbox[Durable outbox]
    Outbox --> Gateway
```

- **Application:** TypeScript, Node.js 26+, Hono and Zod.
- **Persistence:** PostgreSQL 17, SQL migrations, pg-boss and an application-owned job ledger.
- **Messaging:** OpenWA is the primary integration; Gupshup and Meta adapters are also present. OpenWA is unofficial WhatsApp automation and carries platform/account risks; fallback adapters are not a claim of equivalent live acceptance.
- **File validation:** isolated ClamAV, qpdf and Pillow-based image checks, with bounded downloads and staging quotas.
- **Google services:** Document AI, Vertex AI, Drive API and Sheets API.
- **Operations:** Docker Compose and Caddy; separate API, worker and scheduler processes.

PostgreSQL is the workflow source of truth. Drive stores permanent files; Sheets is a reconciled staff-facing projection. The extraction model does not directly mutate Google records or grant access to them. See [ARCHITECTURE.md](ARCHITECTURE.md) and [DATABASE.md](DATABASE.md) for design details; some sections are historical proposals, so reconcile them with current source and task checkpoints.

## Current status

The current implementation is on the default **`master`** branch. The original `fix/security-intake-foundation` branch is retained as development history.

### Evidence available

- The snapshot verification recorded in [TASKS.md](TASKS.md) passed typecheck, lint, build, **250 unit tests, 174 integration tests and 2 end-to-end tests**, using disposable offline PostgreSQL 17.
- Separate native-worker checks exercise real file validation and encrypted staging; their scope and prerequisites are recorded in the native-intake documentation.
- A controlled synthetic-document demonstration exercised real OCR/Vertex calls and Google saves, including independent readback and a second document updating the same row. See [GENUINE_CONNECTED_LIVE_ACCEPTANCE.md](docs/GENUINE_CONNECTED_LIVE_ACCEPTANCE.md).
- The last recorded live pilot is developer-allowlisted and messaging-only. A fresh clone neither connects a WhatsApp account nor starts that pilot.

### Important open gates

- **Job ownership (source-traced, not dynamically reproduced):** a slow extraction can outlive its fixed processing lease and be reclaimed while its original provider calls are still running. This may duplicate paid calls; spending reservations still apply. A slow-provider regression and execution-ownership fix are required before full-live extraction.
- **Browser isolation:** sandbox-required Chromium startup remains blocked in the documented candidate environment. Do not work around it by disabling the sandbox or relaxing host policy without a separately reviewed plan.
- **Live attachments:** real WhatsApp media acceptance and the complete deployed intake-to-permanent-save journey still require separate authorization and evidence.
- **Existing records:** automatic discovery/adoption of the consultancy's existing Sheets and disorganized Drive files is not a completed workflow.
- **Production handoff:** destination/schema mapping, permissions, backup/restore acceptance, capacity checks and cutover remain separate gates. Existing IDs or credentials must not be mistaken for permission to activate production writes.

A proposed context-aware AI coordinator for legacy discovery is **future work**, not an implemented autonomous operator. It must remain behind deterministic consent, identity, approval, spending and write controls.

## Development quickstart

Use a **fresh development checkout and synthetic data only**. Do not run setup, migrations or tests against an existing pilot/production database.

### 1. Get the implementation

Requirements: Git, **Node.js 26 or newer**, and npm. Docker is needed for the database-backed verification path below.

```bash
git clone --branch master https://github.com/Developits/PaperOffice.git
cd PaperOffice
npm ci
```

### 2. Run checks that do not need live credentials

```bash
npm run typecheck
npm run lint
npm test
```

These commands do not start the live WhatsApp gateway or authorize paid OCR/AI. Mock providers are for synthetic development, never a fallback for processing real student documents.

### 3. Run the full isolated verification harness

The existing Linux harness requires Python 3, Docker accessible through an already-authorized `sudo -n docker`, and these locally available images:

```bash
docker pull postgres:17-alpine
docker pull node:26.13.1-bookworm-slim
python3 deploy/native-scanner/verify-checks.py
```

Use the Docker access method approved for your machine for the image pulls. Do not grant broad passwordless Docker/sudo access just to run this example.

The harness runs typecheck, lint, build, unit, integration and end-to-end suites. It uses disposable network-isolated PostgreSQL, read-only source/dependency mounts, synthetic configuration and temporary writable storage, then removes its containers. Image pulls and `npm ci` need network access; the verification containers themselves have no external network. It does **not** run the separate native-scanner suites or prove live-provider behavior.

The harness pins the Node test image independently of the `node >=26` package requirement. Dependencies and images must be available before an offline run.

### Local application processes

For interactive development, configure a dedicated local PostgreSQL 17 database and a private `.env` based on [.env.example](.env.example). Use mock providers, loopback-only API binding, disabled direct sensitive intake and synthetic records. Provision private staging/key files as required by the application; never commit a populated `.env` or keys.

The package entrypoints are:

```bash
npm run migrate       # applies migrations to DATABASE_URL: disposable development DB only
npm run dev           # API
npm run worker:dev    # worker, in a separate terminal
npm run scheduler:dev # scheduler, in a separate terminal
```

These are process entrypoints, not a turnkey production launch command. [compose.dev.yaml](compose.dev.yaml) is a local-only override; the base Compose file also defines application services and Caddy. Inspect selected services, ports, secrets and environment before starting any stack.

## Configuration and runtime modes

Start with [.env.example](.env.example); the enforced schema is [src/config.ts](src/config.ts). The example is a template, **not a production configuration**: in particular, direct sensitive intake defaults to enabled in the historical template/schema and must be explicitly disabled for a messaging-only pilot or the safe development setup above.

- **Mock development:** `PROVIDER_MODE=mock`, `SCANNER_MODE=mock`. No real provider results; use synthetic documents only. Set `API_BIND_HOST=127.0.0.1` for a host-run API and `DIRECT_SENSITIVE_MEDIA_ENABLED=false` unless deliberately testing synthetic intake.
- **Messaging-only pilot:** `PROVIDER_MODE=live`, `LIVE_MESSAGING_ONLY=true`, `SCANNER_MODE=native`, `DIRECT_SENSITIVE_MEDIA_ENABLED=false`, with a nonempty approved `LIVE_PILOT_WA_ALLOWLIST`. Media/OCR/AI/Drive/Sheets operations are disabled; real messaging still needs provider credentials.
- **Developer staging:** explicit OpenWA developer-media selection, native isolated validation and an approved developer allowlist. This is not authorization to turn on OCR or permanent Google writes.
- **Full live:** separate reviewed activation, native scanner wiring, confirmed owner-specific destinations, authenticated providers and durable paid-call authorization. Do not select this mode merely to try the demo.

Important configuration groups:

- `DATABASE_URL`, key-file paths and `TEMP_STORAGE_ROOT`: workflow storage and encryption.
- `WHATSAPP_PROVIDER`, `OPENWA_*`, provider webhook secrets and admin/pilot allowlists: messaging and admission boundaries.
- `GCP_PROJECT_ID`, `DOCUMENT_AI_*`, `VERTEX_*`: exact approved processor/model endpoints. Region examples are not universal defaults; use the processor's actual location.
- `OWNER_SHEETS_ROUTES_JSON`, `DRIVE_ROOT_OWN`, `DRIVE_ROOT_MUKTER`: explicit owner routing. The legacy global Sheet setting is not a safe replacement for approved routing.
- `PAID_MONTHLY_EUR_CENTS`, `PAID_RUN_AUTHORIZATION_ID`, `PAID_TRUSTED_QUOTES_JSON`: application spending controls. A configured number alone does not authorize paid requests or prove a provider-side spending cap.
- `BACKUP_DRIVE_FOLDER_ID`: optional approved encrypted-backup destination, not evidence of a working backup schedule or tested restore.

Keep all real resource mappings, participant identities and credentials outside the public README. Cloud OCR/AI authorization and Workspace access are separate concerns.

## Tests and verification

```bash
npm run typecheck
npm run lint
npm run build
npm test
npm run test:integration
npm run test:e2e
```

**Integration and end-to-end tests require a disposable database and may clear domain tables.** Prefer the isolated harness rather than inheriting an existing `DATABASE_URL`. `npm run test:all` includes the database-backed suites; it does not replace a native-scanner acceptance run.

- `tests/unit/`: domain rules, configuration, adapters and security contracts.
- `tests/integration/`: PostgreSQL workflows and controlled provider boundaries.
- `tests/e2e/`: synthetic application journeys, not real WhatsApp acceptance.
- `tests/native/` and `deploy/native-scanner/`: separately provisioned native validation/worker checks, with resource and signature prerequisites.
- `deploy/openwa/`: pinned gateway patches, contract checks and isolation tooling.

Distinguish **mock tests**, **native validation**, **real-provider demonstrations** and **deployed end-to-end acceptance** when reporting results. Snapshot test counts are recorded evidence, not a continuously updated CI badge. A known passing allowlist fixture emits `TypeError: pool.query is not a function`; see the task ledger rather than treating the run as warning-free.

## Existing students and legacy files

Students already documented in Google Sheets/Drive must not be recreated just because they contact the bot for the first time.

The required continuation flow is:

1. Confirm the newly submitted passport, then search both approved owner Sheets for the identity.
2. Prefer existing Sheet folder/file links; otherwise search the approved Drive location using name variants to find **candidates**, not automatic identity matches.
3. Resolve ambiguous records and authorize the WhatsApp-to-student association through staff before disclosing existing details. Preserve the approved owner.
4. Verify existing files and required sides/parts, distinguish missing from unclear items, and review relevant stored details.
5. Collect only the remaining items and reuse the approved existing row/folder.

**This complete legacy flow is not implemented/accepted yet.** The PostgreSQL passport duplicate guard does not automatically search arbitrary Sheets, and the existing row-adoption helper is not a complete importer. A passport image or matching folder name alone does not authorize access to another person's record. Do not run migration/adoption writes against production without an approved mapping and write plan.

## Security and operations

- Accept PDF, JPEG and PNG under configured limits (default **15 MiB / 15 pages**), with bounded download and quota enforcement. Native validation must fail closed; mock scanning is not malware protection.
- Encrypt temporary files/fields with application-managed keys; use keyed passport lookup rather than plaintext identifiers in logs or primary keys. Protect keys separately from data and backups.
- Treat filenames, OCR text and attachments as untrusted input, including prompt injection. Extract only necessary details and mask identifiers in ordinary messages.
- Keep OpenWA dashboards, QR/session material, operations endpoints and database access private. Never publish secrets, real student fixtures or publicly shared document links.
- Reconcile ambiguous external outcomes before retrying writes. Replacements and staff conflicts require the relevant confirmation/recovery workflow.
- Reserve paid OCR/AI costs durably for every HTTP attempt. Provider alerts and promotional credits are not an application spending boundary.
- Verify cleanup, backup encryption, restricted access and an actual restore drill separately. Retention settings alone do not prove deletion across all providers or operational caches.
- OpenWA platform-policy risks and jurisdiction-specific privacy obligations require operator review. Technical controls are not a legal/compliance certification.

Do not publish credentials or student documents in GitHub issues. Report security problems privately to the repository owner with a redacted reproduction.

## Repository guide

```text
src/
  conversation/    Onboarding, commands, review and language handling
  domain/          Checklist, field and state rules
  adapters/        Google, WhatsApp, storage and provider boundaries
  jobs/            Durable processing, outbox, sync and retention
  repositories/    PostgreSQL access and ledgers
  runtime/         Provider/mode selection and acceptance wiring
  security/        Authorization, scanning, signatures and spend controls
migrations/        Versioned application schema changes
scripts/           Migrations, staff CLI, backups and controlled verification
tests/             Unit, integration, end-to-end and native checks
deploy/            Gateway/scanner packaging and operational tooling
docs/              Runbooks, evidence and scoped acceptance reports
```

### Start here

- [PRD.md](PRD.md) — business rules, checklist and acceptance criteria.
- [ARCHITECTURE.md](ARCHITECTURE.md) — technical design and failure handling.
- [DATABASE.md](DATABASE.md) — identity model and Sheet projection contract.
- [TASKS.md](TASKS.md) — implementation checkpoints, known defects and open gates.
- [Development roadmap](docs/DEVELOPMENT_ROADMAP.md) — delivery and remediation areas.
- [OpenWA v5 gateway](docs/OPENWA_V5_GATEWAY.md) and [browser isolation](docs/OPENWA_BROWSER_ISOLATION.md).
- [Worker native intake](docs/WORKER_NATIVE_INTAKE.md) and [packaged scanner](docs/PACKAGED_NATIVE_SCANNER.md).
- [Financial guard](docs/FINANCIAL_GUARD.md) and [Google authentication](docs/PRODUCTION_GOOGLE_AUTH.md).
- [Pilot operations](docs/PILOT_OPERATIONS.md) — supervised recovery/operations context, not blanket deployment approval.

Historical reports describe what was verified at that checkpoint. Later source/task evidence can supersede an older blocker; an old successful test is not proof of current production readiness.

## Contributing

Keep changes bounded, use synthetic fixtures, and add regression tests before changing behavior. Preserve consent, owner-gate silence, contact authorization, multipart completeness, staff-edit reconciliation and paid-call reservations. Run the relevant checks, document the exact evidence and remaining limitations, and never use a live student database as a test fixture.

No license file is currently included in this repository. Public visibility should not be treated as an explicit open-source license grant.
