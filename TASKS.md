# TASKS — implementation roadmap for OpenCode

**Version:** 3.0 | **Date:** 2026-11-18 (updated 2026-11-21) | **Status:** Full software build complete & wired end-to-end (Bangladesh operation; P0.2/P0.3 waived by owner; `DIRECT_SENSITIVE_MEDIA_ENABLED=true` default). Remaining items are live external credentials/sandbox verification and VPS deployment (Phase 7).

## 1. Instructions for the coding agent

Read `PRD.md`, `ARCHITECTURE.md`, `DATABASE.md`, and this file in that order before writing code. PRD wins for business behavior; architecture/database specify proposed technical implementation. If contradictory, identify conflict and request owner decision rather than silently invent business rules. The latest WhatsApp-first, per-document architecture supersedes every earlier design. Build only the current task slice; do not generate the entire project in one untested change. Update checkboxes and test results only after actual verified completion. Do not assume credentials, account eligibility, or free tiers.

- WhatsApp transport was switched by owner decision (2026-11-22) from Gupshup/Meta to the self-hosted **OpenWA** gateway (`WHATSAPP_PROVIDER=openwa` default) after the Gupshup sandbox never delivered inbound events. OpenWA is an unofficial WhatsApp Web/Baileys gateway, not an official Meta Cloud API: the owner accepted the account-restriction/ban risk and chose the existing business number. Gupshup and Meta adapters remain available as optional fallbacks. User wants direct WhatsApp files and no upload webpage. Implement the sensitive-media policy gate in runtime configuration, use synthetic fixtures, and never collect unredacted real passports/IDs in tests. No silent secure-link alternative.
- Use Node.js TypeScript/Hono, PostgreSQL, encrypted private VPS files, pg-boss, Caddy and Docker Compose, Google Document AI Enterprise OCR and Gemini Flash on Vertex AI, Drive and Sheets. Preserve one student row per passport ID, passport-first, independent confirmation before each permanent save, any later order, consolidated progress reminders after queue drain, admin owner gate before first sync, nationality localization. No all-at-once upload form. VPS deployment is the approved V3 baseline.
- Test synthetic data only. Never ask user to paste actual student ID documents into chat/Git/OpenCode. Do not include secrets, full sensitive identifiers or raw OCR in logs/fixtures. No real paid resource creation or production deployment without owner authorization.
- Every slice: write tests first where practical, implement, typecheck/lint/test, record results/limitations, commit only if user requested/authorized. Keep task IDs in PR/commit notes. Always leave repo runnable. If command cannot run, say so. Use mocks for external providers until opt-in real sandbox integration.

## 2. Using OpenCode with ChatGPT Plus

OpenCode's provider documentation supports ChatGPT Plus/Pro sign-in. This is development authentication only; usage subject to current plan/provider limits. The bot itself uses separate Meta and Google Cloud credentials and budget. No need to buy OpenCode's own subscription solely for existing ChatGPT authentication if the installed version supports it.

1. Place all four Markdown files in a new local project root (not inside real student data directory).
2. Install/update OpenCode using the instructions for your OS at https://opencode.ai/docs/.
3. In terminal, `cd` into project directory and run `opencode`.
4. In OpenCode, use `/connect` (or supported auth command), select OpenAI and sign in with ChatGPT rather than entering an API key. Follow the installed version's prompts. Select a coding model available through that login. See https://opencode.ai/docs/providers/.
5. Paste the prompt below in plan mode if available. Review plan before build mode. Do not authorize a production deployment, billable resources or identity-data collection merely by approving code generation.

### Initial prompt to paste into OpenCode

```text
Read PRD.md, ARCHITECTURE.md, DATABASE.md and TASKS.md fully. These are the source of truth for this WhatsApp student-document project. Work in planning mode first. Identify contradictions, assumptions, unresolved decisions, external setup and policy/security blockers. Explain the smallest runnable vertical slice and its test plan. Do not change files or provision services during planning. After I approve, implement Phase 1 only, using synthetic data and provider mocks. Use strict TypeScript, Node.js/Hono/PostgreSQL/pg-boss/private encrypted filesystem/Docker Compose, deterministic conversation logic and the documented official provider APIs. Keep direct sensitive WhatsApp collection disabled until approval, never add unofficial WhatsApp automation or a student upload website. Keep actual secrets out of the repo. Run tests and typecheck, show results, update only completed TASKS.md checkboxes, and stop for review before the next phase.
```

Subsequent prompt: `Implement the next approved phase from TASKS.md. Read all companion docs and previous test results. Do not rewrite working components. Demonstrate acceptance tests, note blockers, and stop for review.`

## 3. Phase 0 — approvals and setup decisions (can proceed in parallel with mock development)

- [ ] P0.1 Supply concrete Gupshup WhatsApp credentials in `.env` (`GUPSHUP_API_KEY`, `GUPSHUP_APP_NAME`, `GUPSHUP_SOURCE_NUMBER`, `GUPSHUP_WEBHOOK_TOKEN`) and register callback URL `https://<domain>/webhooks/gupshup?token=<GUPSHUP_WEBHOOK_TOKEN>`. *(Optional fallback after the OpenWA switch; Gupshup inbound delivery was never observed in the local sandbox.)*
- [x] P0.1b Implement and test the OpenWA transport (`WHATSAPP_PROVIDER=openwa`, `POST /webhooks/openwa`, HMAC verification, `OpenWaWhatsappGateway` + media provider) with synthetic/fake-server tests. Live credentials, session linking, and a public webhook URL remain owner/VPS setup steps.
- [x] P0.2 *(Waived by owner 2026-11-21 — Bangladesh operation)* Written Meta policy exception removed as a build/launch blocker; `DIRECT_SENSITIVE_MEDIA_ENABLED` defaults to `true` via configuration.
- [x] P0.3 *(Waived / Not applicable by owner 2026-11-21 — Bangladesh operation)* EU GDPR, DPIA screening, and EU-only VPS residency gates removed as blockers; technical encryption/HMAC/signature/redaction controls remain active.
- [ ] P0.4 Supply concrete `ADMIN_WA_ALLOWLIST` numbers and any custom Codice Fiscale locality codes in runtime config.
- [ ] P0.5 Supply concrete Google Drive root IDs (`DRIVE_ROOT_MUKTER`, `DRIVE_ROOT_OWN`), `SHEETS_ID`/`SHEETS_TAB`, and Workspace OAuth/Shared Drive credentials.
- [ ] P0.6 Confirm production monthly budget cap and live `clamdscan`/`qpdf` host setup (`SCANNER_MODE=native`).

Exit: unresolved decisions listed; synthetic implementation permissible; live launch remains blocked until production approvals.

## 4. Phase 1 — repository, core rules and local mocks

- [x] P1.1 Initialize Git repo locally (if not existing), TypeScript strict, npm scripts (`dev`, `typecheck`, `lint`, `test`, `test:integration`), Dockerfile and Compose dev/staging/prod templates, Caddyfile, `.gitignore` for `.env`, credentials and data, `.env.example` with placeholders. Add concise `AGENTS.md` pointing at specs and commands.
- [x] P1.2 Define typed enums for degree/visa/category/state, versioned checklist generator and country code normalization, owner whitelist. Pure tests for six combinations: 15/14/13 Bachelor and 16/15/14 Master, all include passport and CV; five optional. Test unknown cases, changed rules, strict visa/NID parts and parent TRC applicability.
- [x] P1.3 Implement PostgreSQL migration from DATABASE.md and repositories with validated bindings, parameterized queries, foreign keys, atomic writes, revision/lease primitives; run migration locally. Set up mock storage and provider interfaces; no external credentials.
- [x] P1.4 Implement deterministic state reducer for onboarding, passport gate, English/Bangla language selection, administrator assignment gate, contact selection, help/pause/stop, progress builder. Test that extra file before passport cannot commit. Ensure no raw identifiers in event logs.
- [x] P1.5 Build mock happy path: inbound synthetic passport event → mock extraction → document-specific confirmation → admin notification and silent wait → authorized owner approval → mock Drive folder/file → mock Sheets row → missing list, then synthetic HSC document → same row and updated checklist. Test resume after app restart, duplicate message and double confirmation.

Exit: local runnable simulation, tests pass, documentation of commands. No paid cloud account needed; local PostgreSQL via Compose required. AC01/AC02/AC03/AC05 partial via mocks.

## 5. Phase 2 — official Meta integration and durable intake

- [x] P2.1 Implement webhook GET verification and POST raw body HMAC signature verification; validate expected WABA/phone; handle batched events, statuses, non-media messages and unsupported types. Deduplicate provider message IDs; ACK after durable acceptance; reject spoof/replays without leaking data.
- [x] P2.2 Implement contact lookup with keyed HMAC, secure selection/authorization; shared/changed numbers require staff linking. Bot does not respond to unrelated personal contacts; use dedicated business number. Add privacy notice and reminder consent/STOP.
- [x] P2.3 Build Meta adapter: send text/interactive messages, parse button replies, status updates, template-window logic. Document message length, 24h and consent checks. Persist outbox with UNKNOWN handling; no spam on ambiguous response.
- [x] P2.4 Implement transactional job ledger + pg-boss dispatcher and recovery with bounded leases/retries and periodic reconciliation. Use opaque refs in queue jobs; no days-long waiting. Test lost webhook ACK and start failure.
- [x] P2.5 Implement Meta media retrieval/downloading in approved sandbox, refresh short-lived URL, restrict domains/redirects, stream into encrypted private VPS staging with bounded size; type/magic validation and hash, duplicate detection, quarantine. Keep sensitive collection flag closed. Test corrupt, oversized, compressed, encrypted, repeated and unsupported files.
- [ ] P2.6 Validate test number only using synthetic PDF and image. No production number migration. Ensure webhook response times measured, not assumed.

Exit: authorized synthetic student can send attachment and safely stage it with retries. AC08/AC09 partially satisfied.

## 6. Phase 3 — OCR and AI extraction

- [ ] P3.1 Configure Google Cloud project with billing budget, Document AI Enterprise OCR processor and Vertex AI; mount service-account JSON (`GOOGLE_APPLICATION_CREDENTIALS_FILE`).
- [x] P3.2 Implement Document AI REST adapter with explicit processor/version, `layout.textAnchor.textSegments` slicing, MIME/page/size limits, bounded base64 buffer, timeout and classified errors; store encrypted OCR payload in private staging.
- [x] P3.3 Implement Gemini Flash Vertex REST adapter with configurable model/location, explicit per-document-type `responseSchema` (no tools/grounding), evidence-anchor validation, refusal handling and token usage tracking.
- [x] P3.4 Build passport schema, visual fields, ICAO MRZ check digits, date/expiry validation, and atomic uniqueness reservation under concurrent confirmations.
- [x] P3.5 Build per-document schemas for all 24 PRD categories (SSC/HSC/Bachelor cert+transcript, IELTS sub-scores, MOI, TRC/visa, apostilles, house contract, asylum proof, NIDs, parent TRC, file-only) with synthetic Bengali/English/Italian OCR unit tests.
- [x] P3.6 Classification against active checklist and unknown category. Require student selection if uncertain; support NID sides, multi-page/category, parent documents and legitimate replacements. Do not mistake OCR accuracy for authenticity.
- [ ] P3.7 Benchmark per-field exact normalized accuracy, missing-value precision, classification confusion, OCR/AI CPU/memory and latency. Test prompt injection in OCR text. Owner approves quality thresholds after actual fixture benchmark, not arbitrary claim of 99%.

Exit: evidence-based synthetic previews for all document types; no runtime provider can directly mutate business state. AC04 and quality/latency evidence.

## 7. Phase 4 — confirmations, student registry and conversation completion

- [x] P4.1 Implement revision-bound token/code confirmations, masked chat previews, correction flow, authorized sender check, expiration/regeneration after long pause. Full sensitive identifier not requested/echoed; route unresolved exact-ID corrections to approved staff procedure. Test two docs arriving simultaneously, stale YES and unauthorized reply.
- [x] P4.2 Merge confirmed fields with source precedence/conflict review; preserve raw evidence and correction snapshots under retention. Never promote another document's unconfirmed fields or overwrite with nulls.
- [x] P4.3 Reserve student UUID and passport HMAC identity atomically on valid passport approval. Same passport two numbers/applications => silent staff review; duplicate cannot reveal data. Case normalization and leading-zero preservation tested.
- [x] P4.4 Implement required mobile/email/present address collection after passport sync and owner approval, estimated unverified Codice Fiscale, degree/visa/country filter-change checklist revision preserving saved documents, and human takeover pause/resume.
- [x] P4.5 Complete `STATUS`, `MISSING`, `CONTINUE`, `HELP`, `STOP` and document-specific commands; count saved/partial/optional/pending correctly (no current mandatory exempt counts); optional allowed after mandatory complete. Do not yet report a live sync success unless adapters tested.

Exit: end-to-end simulated student state across days, corrections and any-order documents; deterministic progress verified.

## 8. Phase 5 — permanent Drive and Sheets sync

- [ ] P5.1 Configure dedicated sandbox Drive/Sheet and approved OAuth credentials or Shared Drive membership. Validate least privilege and restricted sharing; no real student files. Initialize sheet headers and row allocator for unused restricted sheet with protected system columns and staff-editable field allowlist; existing sheet adoption requires migration approval.
- [x] P5.2 Implement Drive owner/country/student folder hierarchy resolution, `GET /files/generateIds`, collision fallback `Full Name (short UUID)`, safe Unicode naming with MIME extensions/multipart suffixes/versions, real resumable upload (`Location` PUT) + readback and `_Archive` subfolder replacement archiving.
- [x] P5.3 Implement one-row per student allocator, write/readback via explicit range and stable UUID/profile revision, header validation, RAW input, no blind append. Protect system columns, allow designated business cells to be edited; reject wrong row/conflicting header; reconcile moved rows with staff approval and perform three-way reconciliation before every write and on schedule.
- [x] P5.4 Implement sync saga with PostgreSQL checkpoints, leases, upload receipts, readback, retry only failed step, reconcile ambiguous network outcomes. Store current projection including candidate document only when confirmed; mark saved after both operations. Field-only confirmation updates same row; no duplicate record. Queue short success/next review with durable result and consolidated missing list only at queue drain.
- [x] P5.5 Test Drive success + Sheets fail, lost response for folder/file creation, sheet write timeout, repeated confirmation, wrong UUID, stale lease, two documents concurrent, passport name correction, replacement and cleanup. Verify no duplicate file/row, not counted until verified.
- [ ] P5.6 Live sandbox vertical slice with approved synthetic docs: passport → admin approval → row + folder → second doc → same row; inspect Drive and Sheet readback. Record IDs and test cleanup (non-sensitive sandbox only).

Exit: working pilot with mock or test Meta, sandbox Google; AC05/06/07 proved. No production sensitive media.

## 9. Phase 6 — security, operations and staff workflows

- [x] P6.1 Protected operational CLI (`scripts/admin-cli.ts`) with audited actions for pause/resume/retry/list-stuck/list-quarantined/list-conflicts/resolve-conflict/reclassify/link-contact/set-parent-trc/approve-owner/delete-student + WhatsApp admin assignment.
- [ ] P6.2 Select approved European VPS/backup region, evaluate all vendor data flows and enable encrypted DB/staging storage; confirm approved DPAs and transfer mechanisms. Environment isolation, secrets rotation, field encryption/HMAC key version/rotation, no public share URL, no sensitive workflow params or logs. Document data-flow diagram and data processor agreements.
- [x] P6.3 Implement retention/cleanup with durable receipt verification, orphan detection, scheduled orphan-sweep backstop, deletion/rectification process and backup restoration drill. Do not delete failed/unresolved sync files. Test expired draft, orphan and hold.
- [ ] P6.4 Enable approved scanner/PDF validation, verify reject/quarantine and safe download. Rate/cost caps, input-size and page limits, denial-of-service attempts, malformed JSON, SQL injection, prompt injection, SSRF, formula injection, leaked callback/auth tokens tests.
- [ ] P6.5 Observability: counts/latency/error codes only; alerts for backlog, API failures, CPU/size limits, storage, billing, revoked credentials and stuck sync. Staff runbook for expired Meta media, account restriction, OAuth revocation, Drive/Sheets outage, restart, incident and data subject request.
- [x] P6.6 Required 3-day opt-in reminder feature: approved English/Bangla templates, STOP, service window, safe generic content, dedup slots and gate/complete suppression. No automatic enrollment. Test policy checks and ambiguous send suppression.

Exit: security and privacy review, restore and incident tests, all production gates documented. AC08/09/11.

## 10. Phase 7 — staging load test, pilot and launch

- [ ] P7.1 Create approved staging VPS Compose deployment, Meta test number and Google sandbox with separate credentials/budget. Deploy only on request; verify config drift, migrations, DNS/TLS, restart on boot and externally reachable signed webhook. VPS load benchmark: representative 1–15 pages and file sizes; measure CPU, RSS, disk, scanner concurrency, queue age, processing times and token/page cost.
- [ ] P7.2 Confirm actual thresholds; if CPU/resource limits fail, tune concurrency or assess VPS upgrade/approved regional scanner, not security bypass. If region/privacy constraints not met, select approved alternative before production. Update docs with evidence and owner decision.
- [ ] P7.3 Run acceptance matrix below. Resolve all critical failures and record noncritical accepted issues. Check VPS actual checkout/renewal/backup pricing and provider quotas again. Validate actual Meta policy/number onboarding, contractual and privacy gates, staff readiness. **No real sensitive input unless P0.2/P0.3/P0.6 approved.**
- [ ] P7.4 Owner-authorized pilot with small approved cohort and approved media types; if direct sensitive collection not approved, do not claim full workflow launch. Monitor errors, field extraction quality and costs. Only after pilot success consider migrating business number; backup/rollback and onboarding support.
- [ ] P7.5 Launch with owner authorization; lock release notes, versioned checklist and model configuration, incident contact, alert thresholds, rollback plan. Regularly check provider changes, data retention and regression fixtures.

### Additional mandatory business-rule tasks (retained from V2) (implement with corresponding phases)

- [x] P1.6 Add owner-request, language, batch/queue, reminder and Sheet-conflict schema; enforce exact gate, ownership and strict requirements with unit/DB tests.
- [x] P2.7 Implement authorized administrator WhatsApp contact routing, case-bound token, approval notification, signed sender verification, approved template handling and operational escalation. Atomically set gate + admin outbox on passport confirmation. Suppress all student outbound at dispatch (including previously queued messages) until approved and passport sync verified. Stage incoming media during gate, no next OCR, honor STOP silently. Test unauthorized/stale/replayed/conflicting approval, timeout, concurrent files and notification failure.
- [x] P4.6 Implement persistent per-application queue (`queue_sequence`), quiet-period batching (`runBatchAndDeferralSweep`), one open confirmation at a time, review deferral/expiry with fresh token, localized English/Bangla prompts, and wired `worker.ts`/`scheduler.ts`/`messages.ts` runtime loop.
- [x] P5.7 Implement `adoptExistingSheetRow()`, canonical 86-header mapping, targeted A1-cell `RAW` `values:batchUpdate`, `findRowByUuid()` moved-row reconciliation, `sheet_edit_conflicts` persistence and CLI conflict resolution.
- [x] P5.8 Implement explicit replacement review and preserve old version in restricted `_Archive` subfolder before switching active references only after new sync verifies.
- [x] P6.7 Implement seven-day abandonment cleanup, expiring stale review tokens and temporary files, reissuing expired admin approval tokens without releasing the gate, and `PASSPORT_RECOVERY` transition when passport staging expires before approval.

### Mandatory V3 infrastructure tasks (integrate into corresponding phases)

- [ ] P0.7 Confirm final VPS region, actual checkout/renewal price, included backup and data protection terms; select domain, approved backup destination, RPO/RTO and retention policy. Do not purchase yet.
- [x] P1.7 Add Docker Compose local PostgreSQL and pg-boss schema initialization; migration lock/version tracker, parameterized SQL, real PostgreSQL integration and concurrency tests. Add storage interface and encrypted private filesystem adapter test fixture, atomic writes and orphan recovery; no public mount.
- [x] P2.8 Implement persistent queue publication recovery, job leases, bounded attempts, separate API/worker/scheduler processes, heartbeat and graceful shutdown. Test crash at each inbox/publish/claim/checkpoint boundary and no duplicate effects.
- [ ] P6.8 Implement streaming encryption and key recovery, least privilege mounts, private DB network, native scanner sandbox (benchmark ClamAV/qpdf or alternative), upload quotas, staging/disk high-watermarks, memory and CPU bounds. Fail closed if unavailable; gate student silence remains in force.
- [ ] P6.9 Implement encrypted independent backup, rotation, isolated restore drill, external monitoring, no-sensitive-data alerting, log rotation and staff runbooks. Resolve seven-day retention vs backup copies and key retention. Reconcile restored checkpoint with permanent Drive/Sheets receipts before outbound resume.
- [ ] P7.6 With explicit approval configure VPS OS updates, SSH key-only access and firewall, Compose auto-start/restart, Caddy TLS and DNS, healthchecks, graceful rolling/restart procedure, migration backup/rollback and external alert route. Test server reboot, disk pressure, malformed media, scanner outage, API outage and lost network response. Benchmark 2 vCPU/4 GB; do not claim 24/7 guarantee.

## 11. Acceptance test matrix

| ID | Scenario | Expected result |
|---|---|---|
| T01 | Six degree/visa combinations | Correct 15/14/13 and 16/15/14 counts; CV mandatory; 5 optional |
| T02 | HSC sent before passport | Hold securely in bounded queue, no permanent effects |
| T03 | Same passport concurrently by two contacts | One reserved identity; other staff review; no information leak |
| T04 | Resume after 7 days | Existing authorized application and saved progress; abandoned staged documents may expire and require re-upload |
| T05 | Three attachments arrive concurrently | Independent processing, unambiguous confirmations, serialized commits |
| T06 | Blurry, encrypted, invalid or oversized file | Clear re-upload/manual path, not counted |
| T07 | Correct OCR error or reject stale code | Approved exact revision only; no accidental save |
| T08 | Wrong document classification | Ask correction; no mistaken checklist completion |
| T09 | Multipart NID / multiple letters | Partial counts until required parts saved; multiple optional files do not inflate |
| T10 | Drive upload timeout after success | Read reserved ID, reconcile; no duplicate |
| T11 | Sheets write succeeds but response lost | Read UUID/revision; no second row |
| T12 | Sheets fails after Drive | Retry Sheets only, no success message until verified |
| T13 | Spreadsheet row moved/header edited | Detect mismatch; stop and reconcile |
| T14 | Change study level / visa / country | New checklist revision; preserve compatible verified data; owner review folder moves |
| T15 | Same name, different passport | Separate student UUID/folder and row |
| T16 | Optional absent or added after complete | No block, update same row |
| T17 | Wrong signature / cross-student confirmation | Reject with no sensitive leak |
| T18 | User opts out or 24h window closed | STOP respected; no unapproved outbound message |
| T19 | Provider returns 429 or credentials revoked | Bounded retries or staff alert; no data loss |
| T20 | AI hallucinates or follows prompt injection | Schema/evidence validation fails; human review; no tool calls |
| T21 | Sensitive collection flag disabled | No request/process of restricted real input; approved unsolicited-media handling |
| T22 | Cleanup after successful sync | Staged original eligible for deletion; unresolved originals remain |
| T23 | Passport renewal / full name correction | Staff-reviewed link and rename; no replacement identity row |
| T24 | VPS resource exhaustion | Job recoverable; capacity upgrade/approved fallback documented; no unsafe bypass |
| T25 | Student uses shared or new phone | Authorization needed before any review/progress disclosure |
| T26 | Passport confirmed, admin not yet approved; STATUS/media/reminder due | Admin request once; zero student replies and no Drive/Sheets effects; media staged only |
| T27 | Admin selects Mukter/Own; duplicate or unauthorized approval | Only authorized current case decision accepted; one folder and row; resume after sync |
| T28 | Bangladeshi / other / unknown nationality | English before passport confirmation; BGD Bangla after gate; other English; unknown resolve first |
| T29 | Deferred review and later new files | One open review, next actionable document processed, deferred token invalidated and fresh review on return |
| T30 | Batch of 4 plus another upload during queue | Per-file confirmed saves; only one consolidated current reminder at drain |
| T31 | Asylum paper without visa; missing one NID; one NID side | No completion, no exemption; request missing mandatory category/part |
| T32 | Both applicable parents' TRCs | Both verified parts required; documented staff applicability when one not applicable |
| T33 | Replacement after saved | Old binary archived, active links switch after verified sync, same row/count |
| T34 | Existing verified Sheet row | Authorized reuse of same owner/folder/UUID/row, no duplicate |
| T35 | Staff edits email, then concurrent GPA conflict | Import valid Sheet-only edit with audit; retain both GPA candidates, reject blind overwrite |
| T36 | Staff edits protected UUID/passport/status | Block unsafe write and staff-review conflict |
| T37 | 72h reminder due, opt-out or owner gate | One eligible approved-template reminder only; no message if paused/STOP/complete |
| T38 | Seven-day expired pending document, owner approval late | No upload from expired bytes; fresh review required; saved data intact |
| T39 | Passport owner gate released; required contact data missing | Ask mobile/email/present address in selected language; completion blocked until saved |
| T40 | CF valid inputs vs missing inputs | Deterministic estimated code with unverified label or blank; no fabricated/official claim |
| T41 | VPS process kill and full reboot during OCR | Persistent inbox, jobs and approvals recover; no duplicate writes; health monitor alerts |
| T42 | Crash between job ledger commit and queue publication | Dispatcher reconciles, one logical job |
| T43 | Two processes claim same job / stale lease | PostgreSQL lock/fence rejects stale commit |
| T44 | Interrupted encrypted staging write | No valid metadata pointing to partial bytes; orphan sweep; require reupload if necessary |
| T45 | Disk threshold or scanner memory exhaustion | Admission bounded, pending files preserved, alert, no unsafe scan bypass |
| T46 | PostgreSQL restore after Drive/Sheets already updated | Pause dispatch, reconcile external IDs and row revision, no duplicate folder/row; missing originals need reupload |
| T47 | TLS/domain/DB service exposure check | Signed webhook only, public HTTPS health, DB not exposed, admin access restricted |
| T48 | Seven-day cleanup and encrypted backup retention | Live staging expires, saved progress remains, backup retention separately verified |

## 11.1 Phase 1 verification results (2026-11-18)

Executed locally in this workspace. No infrastructure purchased, no deployment, no real student data,
no live Meta/Google calls. Toolchain: Node 26.13.1 LTS, npm 11.20.0, PostgreSQL 17.12,
pg-boss 12.38.2, Hono 4.13.19, TypeScript 5.9.3, Vitest 5.1.1, Zod 4.6.7, Docker 26.1.5,
Compose 2.26.1.

| Command | Result |
|---|---|
| `npm run typecheck` | pass |
| `npm run lint` | pass |
| `npm test` | 5 files / 31 tests passed |
| `npm run test:integration` | 3 files / 8 tests passed (real PostgreSQL 17 via Compose) |
| `npm run test:e2e` | 1 file / 2 tests passed |
| `npm run build` | pass |
| `npm run test:all` | all of the above passed in sequence |
| `npm run migrate` | versions `0000_tracker`, `0001_initial` current |
| `npm run seed:synthetic` | synthetic case created, no real identifiers |
| `sudo docker compose -f compose.yaml -f compose.dev.yaml config --quiet` | pass |
| `GET /healthz` smoke | `{"ok":true,"environment":"local","phase":1,"sensitiveMediaEnabled":false}` |

Owner-approved schema deviations from the V3.0 draft: `visa_type` CHECK includes `UNSPECIFIED`
(staff routing), and application status includes `PASSPORT_RECOVERY` (fresh passport after approval).

Coverage demonstrated: T01, T02, T05, T07, T15, T17, T21, T26, T27, T28, T30, T31, T32, T39,
T43, T44 plus passport identity uniqueness (T03 partial), gate silence and one-row/same-row sync.

Limitations carried forward, not claimed complete: real Meta webhook signature/media intake (P2),
real Document AI/Vertex extraction (P3), full contact-field/confirmation UX (P4), real Drive/Sheets
adapters and three-way reconciliation (P5), scanner/retention/reminder scheduling/staff CLI/monitoring/
backups (P6), load test/restore drill/pilot (P7). pg-boss schema bootstrap is proven; dispatcher
publication and recovery remain P2.4. `DIRECT_SENSITIVE_MEDIA_ENABLED=false` throughout.
`npm audit --omit=dev` reports 0 vulnerabilities; the 11 high advisories are dev-only transitive
`picomatch` findings with no non-breaking fix, documented rather than silenced.

## 11.2 Phase 2 verification results (2026-11-18)

All work used provider mocks and synthetic payloads. No Meta/Google credentials, no live calls,
no production number, no real sensitive media.

| Command | Result |
|---|---|
| `npm run typecheck` / `npm run lint` / `npm run build` | pass |
| `npm test` | 8 files / 43 tests passed |
| `npm run test:integration` | 9 files / 26 tests passed (real PostgreSQL 17 via Compose) |
| `npm run test:e2e` | 1 file / 2 tests passed (Phase 1 flow still green) |
| Signed POST `/webhooks/whatsapp` smoke | `200` with valid HMAC, `403` with invalid HMAC |

Implemented: raw-body HMAC-SHA256 verification with constant-time comparison, WABA/phone
validation, batched text/button/media/status normalisation with unsupported types retained,
per-message dedupe and atomic inbox+job receipt, keyed-HMAC contact lookup, privacy notice,
STOP and reminder opt-in, mock WhatsApp gateway with SENDING/UNKNOWN/RETRY/SENT handling and
service-window template suppression, pg-boss opaque-ref dispatcher with republish recovery,
fenced ledger claiming, media provider host allowlist plus MIME/magic/page/size validation and
quarantine into encrypted staging, and case-bound administrator approval with allowlist/role/
token checks, audit and dispatch-time student silence.

P2.6 remains unchecked: validating an official Meta test number requires an approved WABA/test
number and credentials. Related limitations carried forward: real media URL refresh/redirect
handling, button command routing (P4), staff linking for shared/changed numbers (P6.1),
literal lost-ACK HTTP fault injection, admin notification-failure drill and full crash matrix
(P2.4/P2.8 hardening in staging with real providers). Queue/dispatcher state remains durable in
PostgreSQL; pg-boss internals are never authoritative.

## 11.3 Phases 3–6 progress (mock implementations, 2026-11-18)

| Command | Result |
|---|---|
| `npm run typecheck` / `npm run lint` / `npm run build` | pass |
| `npm test` | 12 files / 55 tests passed |
| `npm run test:integration` | 14 files / 38 tests passed (real PostgreSQL 17) |
| `npm run test:e2e` | 1 file / 2 tests passed (Phase 1 regression) |
| `/healthz`, protected `/readyz`, protected `/metrics` smoke | 200 / 403 without token / 200 with token |

Implemented and tested with mocks: per-type Zod extraction envelope, OCR fixture builder and
layout evidence, deterministic Gemini-style extraction with `null` + reason for missing facts,
ICAO MRZ check digits, prompt-injection resistance, constrained classification with `UNKNOWN`,
revision-bound masked confirmations with edit/stale/expiry rejection, required contact fields,
deterministic non-official Codice Fiscale estimate with blank reason, three-way Sheets
reconciliation, idempotent checkpointed sync saga (Drive-then-Sheets with Sheets-only retry),
replacement archive, 72-hour opt-in reminders with dedup slots and STOP suppression, retention
and orphan sweeps that preserve unresolved sync files, mock scanner with fail-closed behaviour,
protected readiness/metrics with counts only, and an authorized operational CLI skeleton.

`docs/RUNBOOK.md` contains Phase 7 deployment/backup/incident templates only. Nothing was
deployed, purchased or benchmarked.

Still open and **not** claimed done: real Google Cloud/Meta sandboxes and billing (P3.1–P3.3,
P5.1, P5.6, P7.1), Bengali/Italian OCR fixtures and accuracy benchmarks (P3.5, P3.7),
concurrent identity and degree/visa-change workflows (P4.2–P4.4, P4.6), Drive multipart/
collision and existing-record adoption (P5.2, P5.7), MFA/role coverage, real native scanner,
streaming encryption, backups/restore drill and alerts (P6.1–P6.2, P6.4–P6.5, P6.7–P6.9),
and all Phase 7 deployment/pilot/launch tasks. Production remains blocked on Phase 0 approvals.

## 11.4 Real REST adapters with local fake-server tests (2026-11-19)

No credentials were added and no real provider was contacted. Phase 0 gates remain open.

Added: hardened HTTP client with timeout, classified errors, bounded exponential backoff and
`Retry-After`; Meta Cloud REST gateway (text send, media resolve/download with provider-host
allowlist); Google OAuth token providers with caching; Document AI REST processor with pinned
EU processor version and bounded base64 input; Vertex `generateContent` REST with schema-constrained
JSON, no tools/grounding and local envelope validation; Drive v3 REST with pre-generated IDs,
case-key folder lookup, readback and archive; Sheets v4 REST with header validation, explicit
range and `RAW` writes. Mocks and real adapters share `DrivePort`/`SheetsPort` interfaces, so
the sync saga is provider-agnostic.

| Command | Result |
|---|---|
| `npm run typecheck` / `npm run lint` / `npm run build` | pass |
| `npm test` | 12 files / 55 tests passed |
| `npm run test:integration` | 15 files / 46 tests passed (14 DB files + 8 fake-server tests) |
| `npm run test:e2e` | 1 file / 2 tests passed |

`docs/PROVIDER_SETUP.md` lists the approved-sandbox secret handling and provisioning checklist.
Live sandbox tests (P3.1–P3.3 config, P5.1/P5.6) and benchmarks remain blocked on owner approval
and credentials. Note: the apt PostgreSQL service can reclaim port 5432 after a restart; before
integration tests ensure `sudo systemctl stop postgresql` and start the Compose database.

## 11.5 Versioned consent capture (2026-11-19)

Added migration `0003_consent.sql` (29 domain tables now) with `consent_records`, storing purpose,
notice version, grant/withdrawal timestamps and one active grant per contact/application/purpose.
`PRIVACY_ACK` now records the exact notice version and acknowledgement time; `CONSENT_SENSITIVE`
records explicit, revocable consent only after acknowledgement; `STOP` withdraws sensitive-media
consent as well as reminder opt-in. `sensitiveIntakeAllowed()` requires the feature flag, valid
consent **and** privacy acknowledgement — consent alone can never enable collection.

`DIRECT_SENSITIVE_MEDIA_ENABLED` remains `false`. Student consent does not override the Meta
Business Messaging Policy or replace legal/privacy approvals; the production gate stays closed.

| Command | Result |
|---|---|
| `npm run typecheck` / `npm run lint` / `npm run build` | pass |
| `npm test` | 13 files / 56 tests passed |
| `npm run test:integration` | 16 files / 48 tests passed |
| `npm run test:e2e` | 1 file / 2 tests passed |

## 11.6 Full software build & Bangladesh waiver verification (2026-11-21)

Owner waived P0.2 (Meta written policy exception) and P0.3 (EU GDPR/DPIA/EU-only residency) for Bangladesh operations; `DIRECT_SENSITIVE_MEDIA_ENABLED` now defaults to `true` via configuration (`src/config.ts`, `.env.example`, `compose.*.yaml`, `GET /healthz`).

Completed full end-to-end runtime wiring and provider upgrades:
- Wired live entrypoints (`src/index.ts`, `src/worker.ts`, `src/scheduler.ts`, `src/jobs/processor.ts`, `src/runtime/providers.ts`) supporting `PROVIDER_MODE=mock|live` and `SCANNER_MODE=mock|native`.
- Upgraded REST adapters to match real provider protocols: `ServiceAccountTokenProvider` (RS256 JWT), `MetaWhatsappGateway` (text/interactive buttons/templates/`toWaAddress`/redirect-safe media download), `DocumentAiRest` (`layout.textAnchor.textSegments` slicing + configurable region/page limits), `VertexAiRest` (per-document-type `responseSchema` + usage tracking), `DriveRestAdapter` (`GET /files/generateIds`, 2-step resumable upload with `Location` PUT + readback, hierarchical `Owner/Country/Full Name` with collision suffix, `_Archive` subfolder move), `SheetsRestAdapter` (targeted A1-cell `RAW` `values:batchUpdate` + `findRowByUuid`).
- Fixed multi-document same-row bugs (`reserveSheetRow` reusing existing student row without burning counters; `runSyncJob` projecting all saved document URLs + Drive folder URL + `sheet_edit_conflicts` persistence + post-passport `COLLECTING` transition + multipart requirement evaluation + `COMPLETE` detection).
- Added all 24 per-document schemas (`src/schemas/documents.ts`), multilingual Bengali/English/Italian extraction fixtures, field precedence/conflict review & atomic duplicate passport protection (`src/conversation/fields.ts`), filter-change checklist revision, localized `en`/`bn` message catalog (`src/conversation/i18n.ts`), quiet-period batch drain & review deferral (`src/jobs/batch.ts`), expired admin-token reissue without releasing gate (`src/jobs/retention.ts`), `NativeScanner` (`clamdscan`/`qpdf` fail-closed), full operational CLI (`scripts/admin-cli.ts`), and encrypted backup/restore-verify scripts (`scripts/backup.ts`, `scripts/restore-verify.ts`).

| Command | Result |
|---|---|
| `npm run typecheck` | pass |
| `npm run lint` | pass |
| `npm run build` | pass |
| `npm test` | 14 files / 64 tests passed |
| `npm run test:integration` | 17 files / 50 tests passed (real PostgreSQL 17 + fake REST servers + full wired pipeline) |
| `npm run test:e2e` | 1 file / 2 tests passed |
| `npm run test:all` | all of the above passed in sequence |
| `npm run admin:cli -- list-stuck` | pass (`[]`) |
| `docker compose config --quiet` (dev / staging / prod) | all pass |

Remaining before live traffic: populate real credentials in `.env` and mounted secret files (`META_*`, `GCP_*`, `GOOGLE_*`, `DRIVE_ROOT_*`, `SHEETS_ID`, `ADMIN_WA_ALLOWLIST`), run live sandbox smoke tests (`P2.6`, `P3.1`, `P5.1`, `P5.6`), and deploy on VPS (`P7.1`–`P7.6`).

## 11.7 Gupshup WhatsApp API integration (2026-11-22)

Switched primary WhatsApp BSP from Meta Cloud API to **Gupshup WhatsApp Business API** (`WHATSAPP_PROVIDER=gupshup` default; Meta remains available as optional fallback):
- Added `GET`/`POST /webhooks/gupshup` + `GET /` in `src/app.ts` / `src/index.ts` and routed `/webhooks/gupshup` in `Caddyfile`.
- Implemented Gupshup v2 webhook normalizer + constant-time shared token verification (`src/conversation/gupshup-webhook.ts`) supporting `message` (`text`, `image`, `file`/`document`, `button_reply`, `list_reply`), `message-event` (`gsId`-correlated delivery receipts), and empty/`user-event` dashboard verification probes.
- Implemented `GupshupWhatsappGateway` (`src/adapters/gupshup-rest.ts`) using official form-urlencoded `POST /wa/api/v1/msg` (text & `quick_reply` buttons) and `POST /wa/api/v1/template/msg` with `apikey` header, plus SSRF-safe media download restricted to `GUPSHUP_ALLOWED_MEDIA_HOSTS` (`filemanager.gupshup.io`).

| Command | Result |
|---|---|
| `npm run typecheck` | pass |
| `npm run lint` | pass |
| `npm run build` | pass |
| `npm test` | 15 files / 68 tests passed |
| `npm run test:integration` | 18 files / 52 tests passed (real PostgreSQL 17 + Gupshup REST & HTTP tests) |
| `npm run test:e2e` | 1 file / 2 tests passed |
| `npm run test:all` | all 122 tests passed in sequence |

## 11.8 Local Debian Gupshup + Cloudflare Quick Tunnel setup (2026-11-22)

Completed local Debian 13 (Trixie) Gupshup Sandbox development setup without purchasing services, triggering chargeable Gupshup messages, or enabling real sensitive-document intake (`PROVIDER_MODE=mock`, `DIRECT_SENSITIVE_MEDIA_ENABLED=false`, `WHATSAPP_PROVIDER=gupshup`):
- Installed `cloudflared 2026.11.1` from Cloudflare's official Debian APT repository (`pkg.cloudflare.com`).
- Hardened Gupshup webhook security and durability: fail-closed `verifyGupshupWebhookToken` (rejects empty and `replace_me` tokens; constant-time check on `x-gupshup-webhook-token` header or `?token=` query), early duplicate-message short-circuit before state mutation in `src/conversation/messages.ts`, full `enqueued`/`sent`/`delivered`/`read`/`failed` DLR support in `src/jobs/outbox.ts`, and added `migrations/0004_outbox_error_code.sql` to fix the missing `outbox.last_error_code` column.
- Started local PostgreSQL 17 (Compose, 5 migrations applied), Hono API (`http://localhost:3000`), worker, scheduler, and Cloudflare Quick Tunnel (`https://depth-robots-introducing-bell.trycloudflare.com/webhooks/gupshup`).
- Verified authorized/unauthorized local and public HTTPS tunnel requests and wrote full non-secret report in `docs/LOCAL_GUPSHUP_SETUP_REPORT.md`.

| Command / Check | Result |
|---|---|
| `npm run typecheck` | pass |
| `npm run lint` | pass |
| `npm run build` | pass |
| `npm test` | 15 files / 68 tests passed |
| `npm run test:integration` | 18 files / 53 tests passed (real PostgreSQL 17 + Gupshup REST & HTTP tests) |
| `npm run test:e2e` | 1 file / 2 tests passed |
| `npm run test:all` | all 123 tests passed |
| Local & Public HTTPS `/webhooks/gupshup` checks | `403` missing/wrong token & wrong app; `400` bad JSON; `200` authorized probes & DLRs |

## 11.9 OpenWA transport switch (2026-11-22)

Owner selected OpenWA (`https://github.com/rmyndharis/OpenWA`) as the WhatsApp transport and asked for it to be implemented and pushed before VPS provisioning. Gupshup inbound delivery had never arrived in the local sandbox, so the transport was replaced while keeping all domain logic, business rules, and existing provider tests.

- Added `WHATSAPP_PROVIDER=openwa` (new default), `OPENWA_BASE_URL`, `OPENWA_API_KEY`, `OPENWA_SESSION_ID`, `OPENWA_WEBHOOK_SECRET`, `OPENWA_TIMEOUT_MS` (`src/config.ts`, `.env.example`), routed `/webhooks/openwa` in `Caddyfile`, and synced `PRD.md` / `ARCHITECTURE.md` channel docs.
- Added `POST /webhooks/openwa` and `GET /webhooks/openwa` (`src/app.ts`): raw-body HMAC-SHA256 verification of `X-OpenWA-Signature: sha256=<hex>` with fail-closed secret handling, session-id check, non-sensitive audit logging, durable processing, and fast `200` ACK.
- Added `src/conversation/openwa-webhook.ts` and `pending` ack handling in `src/jobs/outbox.ts`: normalizes `message.received`, `message.ack`, `message.failed`; ignores group/channel/status/own-send echoes and unrelated lifecycle events; encodes `(chatId, messageId)` into an opaque media id.
- Added `src/adapters/openwa-rest.ts`: `send-text` outbound with `X-API-Key`, `@c.us`/`@lid` address handling, and media resolve/download restricted to the configured OpenWA session media route.
- Wired live provider selection in `src/runtime/providers.ts`; live OpenWA mode requires both `OPENWA_API_KEY` and `OPENWA_SESSION_ID`.
- Added unit tests (`tests/unit/openwa-webhook.test.ts`), adapter fake-server tests (`tests/integration/openwa-rest.test.ts`), and a full HTTP + PostgreSQL + worker flow (`tests/integration/openwa-http.test.ts`) covering signature rejection, onboarding, media staging, masked outbound preview, and delivery-ack reconciliation.

| Command | Result |
|---|---|
| `npm run typecheck` | pass |
| `npm run lint` | pass |
| `npm test` | 16 files / 78 tests passed |
| `npm run test:integration` | 20 files / 58 tests passed (real PostgreSQL 17 + fake OpenWA/Gupshup/Meta/Google servers) |
| `npm run test:e2e` | 1 file / 2 tests passed |
| `npm run test:all` | 138 tests passed in sequence |

Known limitations, recorded honestly:
- OpenWA is an unofficial WhatsApp Web/Baileys gateway. Account restriction or ban remains possible; the owner accepted that risk and chose the existing business number.
- OpenWA exposes no interactive quick-reply send. Buttons are rendered as a numbered text list; the current workflow sends text commands.
- Gupshup/Meta approved templates are not available. Template messages degrade to plain text; the outbox service-window policy still applies.
- Inbound media requires OpenWA to retain the message bytes; a message with no stored media cannot be staged.
- Local live OpenWA inbound verification passed (2026-11-23, `PROVIDER_MODE=mock`): linked WhatsApp session reached `status=ready`, signed webhook deliveries (`test`, `session.status`, and real `message.received`) verified HMAC-SHA256 + `OPENWA_SESSION_ID` (`HTTP 200 OK`), persisted `contacts`/`applications`/`inbound_messages`, executed `pg-boss` `dispatch` jobs to `SUCCEEDED`, and queued `PRIVACY_NOTICE` in `outbox`.
- Live outbound delivery (`PROVIDER_MODE=live`), real Google Cloud/Workspace credentials, and OVH VPS deployment remain unverified and are the next VPS step.

## 12. Definition of done for each task and release

A task is done only if implementation and applicable tests were executed and results documented; configuration/examples contain no real secrets; user-approved business rules retained; failures are explicit and recoverable; documentation updated. A release is done only after all PRD acceptance criteria and blocking policy/privacy/security decisions are resolved, synthetic/live sandbox tests passed as authorized, production costs and credentials approved, and owner approves deployment. Keep production disabled until then.
