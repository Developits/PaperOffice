# PaperOffice

PaperOffice is a self-hosted, WhatsApp-first document collection assistant for admissions consultancies. It coordinates multi-step student intake, document review, staff ownership, and confirmed synchronization to Google Drive and Google Sheets.

**Status: development snapshot, not a production-ready release.** The repository contains substantial workflow, provider, security, and operations code, but it does not demonstrate a continuously deployed end-to-end WhatsApp-to-Google service. Use synthetic data and mock providers for development.

## Intended workflow

```text
Student on WhatsApp
  -> privacy acknowledgement and sensitive-media consent
  -> degree, location, and visa context
  -> passport-first document intake
  -> file validation, OCR, structured extraction, and review
  -> authorized staff ownership gate
  -> confirmed Drive file and Sheets record
  -> remaining checklist items, reminders, and completion tracking
```

PaperOffice does not make admissions or visa decisions, certify document authenticity, or authorize an AI model to choose record ownership.

## Implemented areas

- Conversation state and multilingual message handling
- Checklist generation and multipart document requirements
- Consent, contact authorization, ownership, and staff-review gates
- Provider adapters for OpenWA, Gupshup, Meta, Google Document AI, Vertex AI, Drive, and Sheets
- Document validation, encrypted temporary staging, bounded downloads, and retention jobs
- Revision-bound student review and confirmation
- PostgreSQL repositories, SQL migrations, pg-boss workers, application job ledgers, and an outbox
- Admin CLI, migration, reconciliation, backup, restore-verification, and synthetic-data scripts
- Unit, PostgreSQL integration, end-to-end, native-scanner, and provider-boundary test code

Adapters and tests are not evidence that live third-party accounts are configured or approved.

## Architecture

```text
WhatsApp gateway -> Hono API -> PostgreSQL 17
                         |            |
                         |            +-> pg-boss worker / job ledger
                         |                         |
                         |                         +-> scanner and encrypted staging
                         |                         +-> OCR and structured extraction
                         |                         +-> confirmed Drive / Sheets sync
                         |
                         +-> durable outbound-message outbox

Scheduler -> PostgreSQL jobs and retention work
```

The base Compose configuration defines PostgreSQL, API, worker, scheduler, and Caddy services on an internal network. PostgreSQL is the workflow source of truth; external storage is reached through explicit adapters.

## Technology

- TypeScript and Node.js 26+
- Hono and Zod
- PostgreSQL 17, SQL migrations, and pg-boss
- Docker Compose and Caddy
- Vitest, ESLint, and TypeScript

## Development setup

Requirements:

- Node.js 26 or newer and npm
- A dedicated PostgreSQL 17 development database
- Docker only when using the repository's containerized verification/deployment tooling

Install dependencies and run checks that do not require live providers:

```bash
npm ci
npm run typecheck
npm run lint
npm test
```

Create a private `.env` from the template and keep the default development path synthetic:

```bash
cp .env.example .env
```

At minimum, review `DATABASE_URL`, local key-file paths, staging storage, `PROVIDER_MODE`, `SCANNER_MODE`, API binding, and direct-media intake before starting a process. `.env.example` contains placeholders, not production values. Do not point development commands at an existing pilot or production database.

After provisioning a disposable development database and the required local key files:

```bash
npm run migrate
npm run dev
```

Run the worker and scheduler in separate terminals when the workflow under test needs them:

```bash
npm run worker:dev
npm run scheduler:dev
```

Mock providers are for synthetic development only and must not process real student documents.

## Verification commands

```bash
npm run typecheck
npm run lint
npm run build
npm test
npm run test:integration
npm run test:e2e
```

Integration and end-to-end tests require a disposable PostgreSQL database and may modify domain tables. Native file validation and OpenWA isolation have separate prerequisites under `deploy/` and `docs/`; they are not implied by `npm test`.

## Runtime configuration

Configuration is validated in `src/config.ts` and documented by `.env.example`. Major groups include:

- PostgreSQL, pg-boss schema, staging paths, encryption keys, and passport lookup key
- Messaging provider selection, webhook credentials, and pilot/admin allowlists
- Scanner mode, file/page limits, staging quotas, and retention
- Document AI and Vertex AI project, location, processor, and model settings
- Google Workspace OAuth and explicit Drive/Sheets owner routing
- Paid-call authorization and application-side spending controls
- Backup destination and retention

Keep credentials, participant identities, destination IDs, and real document data out of the repository and issue tracker.

## Deployment and operations

`compose.yaml` is a production-oriented base, not a one-command production approval. It does not publish PostgreSQL, mounts key files into application services, and exposes Caddy on ports 80 and 443. Development, staging, Google-auth, native-scanner, and gateway overrides live in separate Compose files.

Before any live activation, operators must independently review provider authorization, scanner isolation, database migrations, destination mappings, backup/restore, retention, spending limits, browser isolation, and WhatsApp account policy. No public deployment is identified by repository metadata or GitHub deployment records.

## Repository map

```text
src/conversation/        Intake and messaging workflow
src/domain/              Checklist and state rules
src/adapters/            Messaging, Google, storage, and provider adapters
src/jobs/                Processing, sync, outbox, and retention jobs
src/repositories/        PostgreSQL access and ledgers
src/runtime/             Provider/mode wiring
src/security/            Authorization, signatures, scanner, and spend controls
migrations/              Ordered SQL migrations
scripts/                 Migration, admin, backup, and verification tools
tests/                   Unit, integration, end-to-end, and native checks
deploy/                  Compose files, gateway, scanner, and service tooling
docs/                    Runbooks and scoped evidence reports
```

Start with `PRD.md`, `ARCHITECTURE.md`, `DATABASE.md`, and `TASKS.md` before changing workflow or operating boundaries.

## License

No license file is included. Public repository visibility does not grant an open-source license by itself.
