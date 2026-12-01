# TASKS — implementation roadmap for OpenCode

## Offline production-readiness closure — 2026-12-01

- [x] **Pillar 2A (`verify-worker.py` + rebuilt `paperoffice-worker-intake:local`):** Fixed host `PIL` dependency in `deploy/native-scanner/verify-worker.py` (falls back to `/opt/image-python/bin/python3.14` inside `paperoffice-image-tools:local`), rebuilt `paperoffice-worker-intake:local`, and passed `python3 deploy/native-scanner/verify-worker.py --openwa-developer` (exit **0**, 20 native ClamAV/qpdf/Pillow cases, pilot untouched).
- [x] **Pillar 1 (OpenWA sandboxed operational overlay & UID-20002 profile migration):** Added `deploy/compose.openwa-sandboxed.yaml`, `OPENWA_INTERNAL_NETWORK` host binding in `deploy/openwa/wa.config.mjs`, and copy-only `deploy/openwa/migrate-profile-uid.py` (`test_migrate_profile_uid.py` **3/3** pass; `compose config --quiet` exit **0**; `verify-isolation.py` exit **0**).
- [x] **Pillar 4 (`production-2027` workbook preflight):** Added `src/runtime/workbook-2027-preflight.ts` and `scripts/workbook-2027-preflight.ts` (`npm run workbook:preflight`) with 73-header diffing, safe `BU1: "Missing Documents"` initialization, and duplicate-passport row scanning (`tests/unit/workbook-2027-preflight.test.ts` **3/3** pass).
- [x] **P5.6 (Sandbox cleanup tooling):** Added `DrivePort.trash` / `SheetsPort.clearRow`, `src/runtime/sandbox-cleanup.ts`, and `scripts/sandbox-cleanup.ts` (`npm run sandbox:cleanup`) with fail-closed `DEMO|SANDBOX` tab guard, `--dry-run`, and readback verification (`tests/integration/p5-6-sandbox-cleanup.test.ts` **2/2** pass).
- [x] **P6.5 (Observability, alerts & runbooks):** Added latency/error-code metrics in `src/security/metrics.ts`, `GET /metrics/detailed`, `GET /alerts` (`src/runtime/alerts.ts`, `scripts/check-alerts.ts`, `npm run ops:alerts`), and expanded `docs/RUNBOOK.md` with full P6.5 incident runbooks (`tests/integration/p6-5-observability-alerts.test.ts` **2/2** pass).
- [x] **P6.2 / P6.9 / P7.1 (Key rotation, data-flow doc & capacity benchmark):** Added `decryptFieldWithKeyring`, `rotateFieldEnvelope`, and `passportLookupHmacCandidates` (`tests/unit/key-rotation.test.ts` **2/2** pass), `docs/DATA_FLOW_AND_SECURITY.md`, and `scripts/benchmark-capacity.ts` (`npm run benchmark:capacity`: 30 concurrent webhooks, `webhookP95Ms=57.08ms < 2000ms` AC10 target).
- [x] **Full offline suite (`python3 deploy/native-scanner/verify-checks.py && git diff --check`):** Exit **0** — typecheck, lint (0 warnings), build, **41 unit files / 278 tests**, **39 integration files / 221 tests**, **1 e2e file / 2 tests** passed.
- [x] **Step 1 (2026-12-01, €0 read-only):** Ran `preflightWorkbook2027` on live `Own` and `Mukter` 2027 workbooks (`Information` tab): both matched 72/72 headers (`A`–`BT`) with `MISSING_BU_COLUMN_ONLY` (`BU1` `"Missing Documents"`) and 0 duplicate passports (Own: 5 legacy rows, next row 8; Mukter: 97 legacy rows, next row 100).
- [x] **Step 2 / P5.6 (2026-12-01, €0 DEMO-only):** Executed `runSandboxCleanup` (`dryRun: false`) across all 3 synthetic DEMO sets on `154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI` (`GENUINE PROVIDER ACCEPTANCE V1`, `PILLAR 3 PILOT WORKER V1`, `INFORMATION 2027 DEMO V1`): 5 Drive items reversibly trashed (`verifiedGone: true`), 4 Sheet rows cleared (`verifiedCleared: true`), header rows intact (`86`/`91`/`73`).
- [x] **Step 3 (2026-12-01, €0):** Recreated live `paperoffice-pilot-{api,worker,scheduler}` on `paperoffice-worker-intake:local` (`3be35df986a3`; rollback tag `paperoffice-worker-intake:pre-step3-rollback`) while keeping `paperoffice-openwa-pilot` stopped. Verified `/healthz` (`200`), `/readyz` (`200`, 12 migrations through `0011_execution_ownership`), `/alerts` (`403` unauth / `503 CRITICAL` auth reporting 4 historical `dead_jobs` and 1 `provider_uncertain_jobs`, zero PII), `/metrics/detailed` (`200`), and live `dispatcher.ts` `redactError` logging.
- [x] **Step 4 (2026-12-01, €0):** Owner confirmed `File check` (`gid=607255483`) stays staff/formula-driven (bot writes only to `Information`). Added `appendDimension` grid expansion to `SheetsRestAdapter.writeHeaderCell`, initialized `BU1: "Missing Documents"` on both live 2027 workbooks (`Own` and `Mukter`), and verified 73/73 headers (`READY`, 0 diffs, 0 duplicate passports) via independent readback. Updated `OWNER_SHEETS_ROUTES_JSON` (`schema: "production-2027"`, `tab: "Information"`) in private pilot config (`pillar3.env.pre-step4.bak` saved) and recreated `paperoffice-pilot-{api,worker,scheduler}`; verified `/healthz` (`200`) and `/readyz` (`200`).
- [ ] **Remaining external/owner-gated items (cannot be closed offline):** WhatsApp account restriction timer & live `P2.6` attachment test; production `DRIVE_ROOT_OWN` / `DRIVE_ROOT_MUKTER` IDs (currently still on DEMO Drive roots); `HSC_CERT` same-row live pilot run; live `P3.7` provider benchmark sign-off; off-host backup destination & live VPS `P6.9`/`P7.x` cutover.

## Pillar 4 — 73-column production-2027 Information workbook adapter (offline verified) — 2026-11-30

- [x] Implemented `src/domain/workbook-2027.ts` (`PRODUCTION_2027_HEADERS`: exact 72 `Information` columns `A`..`BT` plus Col `BU` `Missing Documents`), `Passport Number` (Col K) row identity, legalization formatting (`Apostilled` / `MoFA Attested`), `Present Documents` union-merge, `Missing Documents` projection, and 9 protected staff-owned columns (`Assigned email`, `Money received`, `money Spent`, `stduent checked`, `CV Status`, `CIMEA status`, `SOP status`, `Universitaly status`, `Emergency contact`).
- [x] Extended `SheetsPort`, `SheetsRestAdapter`, `MockSheetsAdapter`, `buildOwnerSheets` (`schema: 'production-2027'`), `reserveSheetRow` (`adoptedRowNumber` / `minNextRow`), and `runSyncJob` (`src/jobs/sync.ts`) with legacy-row adoption (preserving existing non-empty legacy cells) and fail-closed `WRONG_ROW_PASSPORT` / `DUPLICATE_PASSPORT_ROW_IN_SHEET` guards.
- [x] Verified offline via `python3 deploy/native-scanner/verify-checks.py && git diff --check` (exit **0**): typecheck, lint (0 warnings), build, **39 unit files / 273 unit tests** (including `tests/unit/workbook-2027.test.ts`), **37 integration files / 215 integration tests** (including `tests/integration/workbook-2027-sync.test.ts`), and **1 e2e file / 2 e2e tests** passed.
- [x] Verified live zero-spend `production-2027` sync against cloned DEMO tab `INFORMATION 2027 DEMO V1` (`154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI#gid=541830622`): 73-header validation, legacy row 2 adoption (`LEG2027001`), staff-edit resilience (`Money received`, `CIMEA status`), `12th grade legalization` (`Apostilled` & `MoFA Attested`), `Present Documents` union-merge, `Missing Documents` (`BU`) updates, new student allocation at row 4 (`NEW2027999`), and `WRONG_ROW_PASSPORT` fail-closed guard all passed.
- [x] Live production workbooks (`for AI OUR 2027 Database` / `for AI Moktar 2027 Database`): `BU1: "Missing Documents"` initialized and verified (73/73 headers, 0 duplicates), `File check` (`gid=607255483`) confirmed staff/formula-driven, and `OWNER_SHEETS_ROUTES_JSON` (`schema: 'production-2027'`) activated in private pilot config on 2026-12-01.

## Pillar 3 — Live deployed pilot worker GCP/DEMO verification — 2026-11-30

- [x] Wired `/etc/paperoffice/google/service-account.json` (`root:20001`, `0440`, `--group-add 20001`), Workspace DEMO refresh token, DEMO Own/Mukter Drive roots & Sheet routes (`PILLAR 3 PILOT WORKER V1`), fresh 2026-11-30 EUR Cloud Billing quotes, and immutable 56-cent `financial_runs` ceiling (`242301f0-77da-4e7f-9306-3047345b5662`) into live `paperoffice-pilot-{api,worker,scheduler}` while keeping `paperoffice-openwa-pilot` stopped.
- [x] Verified end-to-end deployed Passport + Onboarding V2 flow on `app:7bd7e2b4-d59a-4ed4-b745-588d007c7401`: real `IsolatedScanner` (ClamAV + qpdf `PASSED`) → real `paperoffice-pilot-worker` (`pg-boss` + `0011_execution_ownership`) → live Document AI OCR (`europe-west2`) + live Vertex AI `gemini-3.1-flash-lite` (`eu`) → student `EDIT`/`CONFIRM` → admin `APPROVE Own` → Onboarding V2 `CONFIRM_RESIDENCE` (`ITA`) + `CONFIRM_DEGREE` (`MASTER`) → live Drive/Sheets sync to Own DEMO `PILLAR 3 PILOT WORKER V1` row 2 (`154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI`), 4-level Drive hierarchy `Own -> ITA -> Master -> SYNTHETIC PILOT WORKER STUDENT` (`1DjEy3h0yWnJ8PJ_o7OMpzZrQyXqc_PBH`), passport PDF (`1-qVBIRoLCqmV_fhEiopWieBsuZ86E4VY`, 855 bytes, SHA-256 verified), and post-passport V2 onboarding (`VISA_V2` → `READY`, `Desired Program: Computer Science`, `Desired City: Rome; Milan`).
- [x] Live financial & execution-ownership safety fence proven under real failure: on the 2nd document (`HSC_CERT`, `doc:b7d51443-e303-437b-9803-9a0236dc948e`), `IsolatedScanner` (`PASSED`) and Document AI OCR (1 cent) succeeded, then Vertex AI (27 cents) threw 0.68s after dispatch; `0011_execution_ownership` (`provider_pending=true`) immediately quarantined `job:extract:doc:b7d51443-e303-437b-9803-9a0236dc948e` as `DEAD / PROVIDER_OUTCOME_UNCERTAIN` with **zero blind retries** and exact **56/56 EUR cents held** (4 reservations: `1, 27, 1, 27`; `spent_cents=0`; `remaining=0`).
- [x] Fixed offline (2026-12-01): `src/jobs/dispatcher.ts` (`handleDomainJob` catch block) now logs `[<redacted-code>]`, optional `(status=<httpStatus>)`, and `redactError(error)` before `failJob` (including safe handling of non-object throws). Verified via `python3 deploy/native-scanner/verify-checks.py && git diff --check` (exit **0**: typecheck, lint, build, **39 unit / 273 tests**, **37 integration / 217 tests** including 3 new logging/redaction tests in `tests/integration/execution-ownership.test.ts`, **1 e2e / 2 tests**); `paperoffice-worker-intake:local` and live `paperoffice-pilot-*` containers have not been rebuilt/restarted yet.
- [ ] Open items recorded honestly:
  - `HSC_CERT` same-row update via the deployed pilot worker remains unverified on this run (previously verified on the standalone 2026-11-27 connected runner `GENUINE PROVIDER ACCEPTANCE V1`); `P5.6` sandbox cleanup test remains open while DEMO artifacts are retained.
  - Pillar 2 live WhatsApp attachment remains paused while owner's WhatsApp account restriction timer runs down; Pillar 4 live 2-tab production workbook mapping (`Information gid=0` / `File check gid=607255483`) remains open.

## Pillar 2 Phase 2A — offline worker rebuild & pilot pre-flight — 2026-11-30 (no live changes)

- [x] Updated `deploy/native-scanner/build-worker-local.py` to compile `dist/` offline in a read-only `node:26.13.1-bookworm-slim` container and layer `dist/`, `migrations/` (including `0011_execution_ownership.sql`), and `package.json` onto the cached `prod-deps` runtime base (`sha256:8a8ffd5f685d9e754058c8d5e129399a318305f7e65ed9d655724a490f274ec2`). Rebuilt `paperoffice-worker-intake:local` (`sha256:93626d5844e192f47176d01011d6b772ed060a1b48bc1cce32b3e0745b302a7b`) and verified `dist/{index,worker,scheduler}.js` + `0011_execution_ownership.sql`.
- [x] Read-only live pilot pre-flight (`paperoffice-pilot-postgres`, `paperoffice_pilot`): **0** pending/extract/sync/reconcile jobs (only 7 `dispatch` `SUCCEEDED`, 0 `sync_jobs`), `schema_migrations` at `0004_outbox_error_code` (`0005`–`0011` not yet applied). Host memory `2094 MiB` available, `19G` disk free. All live/retained containers untouched.
- [ ] `python3 deploy/native-scanner/verify-worker.py --openwa-developer` exited 1 on host `ModuleNotFoundError: No module named 'PIL'` (Pillow is installed in `paperoffice-image-tools:local`, not host `/usr/bin/python3`); prior 20-case native pass (`po-path-full-native.json`) remains recorded. **P2.6 and P6.4 remain open** pending Phase 2B developer-staging rollout + single harmless synthetic PDF test.

## Pillar 1 — OpenWA sandboxed Chromium & unsafe-args removal — 2026-11-30 (offline verified)

- [x] Stripped OpenWA core's 6 unsafe upstream Chromium flags (`--disable-site-isolation-trials`, `--ignore-certificate-errors*`, `--disable-features=site-per-process`) via version/SHA-256-guarded `deploy/openwa/browser-args-patch.mjs` and rebuilt offline image `paperoffice-openwa:5.14.1-sandboxed-offline` (`sha256:81dd2793b7b6387dc1020e2d48add85f7989dff2b5cb06907c3a55744dc6c8fc`).
- [x] Authored and loaded narrow `paperoffice-openwa` AppArmor profile (`/etc/apparmor.d/paperoffice-openwa`) + `deploy/openwa/seccomp-paperoffice-openwa.json` while keeping `kernel.apparmor_restrict_unprivileged_userns=1` unchanged on the host.
- [x] `python3 deploy/openwa/verify-isolation.py` and `compose.isolation-offline.yaml config --quiet` exited **0**: `isolation-contract.test.mjs` **2/2** pass, all non-root/cap-drop/read-only/network-none containment checks pass, and Puppeteer launched real sandboxed Chromium (`chrome://sandbox`: `PID namespaces Yes`, `Network namespaces Yes`, `Seccomp-BPF sandbox Yes`, `You are adequately sandboxed.`). Gateway regression matrix **10/11** passed on the new image (`tls-download.test.cjs` omitted its separate dual-cert fixture). Live pilot containers untouched. Details: [OPENWA_BROWSER_ISOLATION.md](docs/OPENWA_BROWSER_ISOLATION.md).
- [ ] Remaining before live OpenWA activation: operational network/relay migration, persistent UID-20002 profile migration, and Pillar 2 (`P2.6` live developer attachment + ClamAV).

## P6.9 / T46 offline restore-drill receipt reconciliation — 2026-11-30 (synthetic only; off-host backup/live drill open)

- [x] Implemented `verifyEncryptedBackupBuffer` and `reconcileRestoredCheckpoint` in `src/runtime/restore-reconcile.ts`, wired opt-in `--reconcile` / `--resume-if-clean` into `scripts/restore-verify.ts`, and fixed `dispatchOutbox` (`src/jobs/outbox.ts`) to suppress queued `STUDENT` outbound messages while `applications.paused = 1` without cancelling them.
- [x] Verified T46 offline in `tests/integration/p6-9-restore-reconcile.test.ts`: pauses active non-archived applications (`RESTORE_RECONCILIATION_PENDING`) before external checks, reconciles newer Drive/Sheets receipts (`sheet_rows`, `sheet_counters`, `drive_folders`, `document_parts.drive_file_id`, `documents.state='SAVED'`, `requirements.status`, `sync_jobs` `RESTORE_RECONCILED`) without creating duplicate folders or rows, marks missing staged originals `NEEDS_REUPLOAD` (expiring open confirmations while keeping `SAVED` docs untouched), blocks auto-resume when an unresolved `sync_job` has missing staged bytes, and preserves `STAFF_TAKEOVER` pauses.
- [x] Full unchanged `python3 deploy/native-scanner/verify-checks.py && git diff --check` exited **0** on disposable offline PostgreSQL 17: typecheck, lint (0 warnings), build, **38 unit files / 269 unit tests**, **36 integration files / 211 integration tests**, **1 e2e file / 2 e2e tests passed**.
- [ ] **P6.9 remains unchecked:** off-host backup destination, external alerts, key escrow, and live VPS restore drill remain open operational gates; zero live config changes, restarts, deployments, paid calls or Google writes occurred.

## P6.4 offline security & negative test hardening — 2026-11-30 (synthetic only; live scanner deployment stays open)

- [x] Added dedicated P6.4 negative/security test suites (`tests/unit/p6-4-security-negative.test.ts` and `tests/integration/p6-4-sql-security.test.ts`) covering leaked callback/auth tokens, malformed JSON, webhook DoS bounds, SSRF/protocol downgrade/userinfo, spreadsheet formula injection, encrypted-staging path traversal/null bytes, media size/magic/encryption/page limits, and PostgreSQL SQL-injection resistance.
- [x] TDD RED (**5 failed / 2 passed**) surfaced and closed five concrete security gaps: `redactSecrets` in `src/security/redaction.ts` now scrubs PEM keys, Bearer tokens, secret headers and query auth/callback tokens; Meta `GET /webhooks/whatsapp` in `src/app.ts` uses `timingSafeEqual` for `hub.verify_token`, caps `hub.challenge` at 256 chars and sets `X-Content-Type-Options: nosniff`; `MetaWhatsappGateway` in `src/adapters/whatsapp-rest.ts` rejects non-HTTPS/non-loopback protocols and URL userinfo before network calls; `sanitizeExportCell` in `src/domain/sheet-mapping.ts` neutralizes leading-whitespace/control-char formula payloads; `EncryptedFilesystemStorage` in `src/adapters/storage.encrypted.ts` rejects null bytes in keys.
- [x] Full unchanged `python3 deploy/native-scanner/verify-checks.py && git diff --check` exited **0** on disposable offline PostgreSQL 17: typecheck, lint, build, **38 unit files / 269 unit tests**, **35 integration files / 207 integration tests**, **1 e2e file / 2 e2e tests passed**.
- [ ] **P6.4 remains unchecked:** enabling approved native scanner/PDF validation in live production/staging and live VPS deployment remain separate operational gates; no live config changes, restarts, deployments, paid calls or Google writes occurred.

## P3.7 offline extraction benchmark & prompt-injection hardening — 2026-11-30 (synthetic only; live benchmark/owner sign-off open)

- [x] Built provider-agnostic benchmark engine (`src/benchmarks/extraction-benchmark.ts`), 18-fixture multilingual synthetic corpus + 3 hostile-model adversarial cases (`tests/fixtures/synthetic/extraction-benchmark-corpus.ts`), and runnable CLI (`scripts/benchmark-extraction.ts`, `npm run benchmark:extraction`). Measures per-field exact normalized accuracy (preserving leading zeros), missing-value precision/recall and false-found count, classification confusion matrix, prompt-injection resistance, and latency/CPU/memory telemetry with explicit `ownerThresholdApprovalRequired: true`.
- [x] Hardened local extraction defenses (TDD RED **4 failed / 0 passed** → GREEN): `validateExtractedSemantics` strips & flags undeclared prompt-injected fields (`UNDECLARED_FIELD_STRIPPED`) while preserving domain aliases, flags missing evidence anchors (`MISSING_EVIDENCE_ANCHOR`), invalid ISO-3/boolean text, null found values and missing `not_found` reasons; `classifyDocument` adds `BACHELOR_SYLLABUS` + Bengali/Italian cues and fixes a Bengali HSC/SSC substring collision exposed by the confusion matrix (`0.9444 → 1.0000`) while still failing closed on cross-category prompt injection; `VertexAiRest.preview` wraps OCR in explicit `BEGIN_UNTRUSTED_OCR_TEXT`/`END_UNTRUSTED_OCR_TEXT` boundaries with zero tools.
- [x] Offline benchmark CLI (`mode: offline-synthetic-mock`): **63/63** normalized exact field matches, **14/14** missing-value precision & recall (**0** false-found), **18/18** classification exact (**0** misclassified, 2 `UNKNOWN` safe fallbacks), **3/3** OCR prompt-injection fixtures passed, **3/3** hostile-model cases caught. Full unchanged `python3 deploy/native-scanner/verify-checks.py && git diff --check` exited **0**: typecheck, lint, build, **262 unit / 206 integration / 2 e2e passed** on disposable offline PostgreSQL 17. Report: [EXTRACTION_BENCHMARK_OFFLINE.md](docs/EXTRACTION_BENCHMARK_OFFLINE.md).
- [ ] **P3.7 stays unchecked:** offline mock accuracy/latency is NOT live Document AI / Vertex AI quality evidence. Live/recorded provider benchmark execution and owner approval of concrete quality thresholds remain open; zero paid calls, Google writes, live config edits or deployments occurred.

## Slow-extraction execution ownership — 2026-11-30 (offline verified)

- [x] Closed the pre-live slow-extraction lease-ownership defect offline (supersedes the historical open defect below): added additive `migrations/0011_execution_ownership.sql` (`jobs.provider_pending`), `src/jobs/execution.ts` (`ExecutionOwnership` ownership assertions + `provider_pending` durable uncertainty fence), heartbeat lease renewal and expired-`provider_pending` quarantine (`DEAD`/`PROVIDER_OUTCOME_UNCERTAIN`) in `src/jobs/dispatcher.ts`, and `retryOnlyRateLimit: true` + pre/post-guard `authorizeAttempt` fencing in `DocumentAiRest` and `VertexAiRest`.
- [x] Enforced per-document extraction serialization and `provider_pending` isolation across both targeted and generic `claimJob` paths (`src/repositories/ledger.ts`), filtered `provider_pending` and active/uncertain same-document extractions in `recoverDueJobs`, asserted ownership before staging-quota reservation and around OCR/AI/commit in `src/jobs/extract.ts` and `src/jobs/processor.ts`, and hardened `scripts/admin-cli.ts` (`retry` fails closed on `provider_pending` via `requeueJob`; added audited `resolve-uncertain-job` via `resolveUncertainProviderJob`; `list-stuck` exposes `last_error_code` and `provider_pending`).
- [x] TDD RED (**2 failed / 15 passed** on new generic-claim/recovery and blind-requeue tests; also fixed a timing race in the heartbeat-failure OCR test) → full unchanged `python3 deploy/native-scanner/verify-checks.py && git diff --check` exit **0**: typecheck, lint, build, **255 unit / 206 integration (17 in `tests/integration/execution-ownership.test.ts`, including independent-process contention) / 2 e2e passed** on disposable offline PostgreSQL 17.
- [ ] Offline synthetic verification only: `0011_execution_ownership.sql` is not applied live; no live config edits, restarts, deployments, paid OCR/AI calls or Google writes. Existing P2.6/P3.7/P5.1/P5.6/P6.4/P6.8, browser sandbox, legacy/workbook adoption and backup/cutover gates remain open.

## Retired transport removed — 2026-11-30

- [x] Owner-requested obsolete transport removal: adapter/normalizer/routes/runtime selector/settings/proxy/examples/dedicated fixtures/setup report removed; OpenWA default and Meta alternative retained. Shared security/status handling and all existing onboarding work preserved. Historical evidence uses generic archival labels, not relabelled provider acceptance.
- [x] Source-first RED **2 failed / 13 passed**; full unchanged `python3 deploy/native-scanner/verify-checks.py` exit **0**: typecheck/lint/build, **255 unit / 187 integration / 2 e2e passed**. No former invalid-pool fixture error in the full log. Logs `/home/ubuntu/.hermes/cache/scratch/po-transport-{red,full-final}.log`; exact manifest, tests and boundaries: [TRANSPORT_RETIREMENT.md](docs/TRANSPORT_RETIREMENT.md). Repository-wide excluded-output case-insensitive search: zero obsolete references; `git diff --check` passed.
- [ ] No live config edits/restart/deployment or paid/Google calls. Operator must reconcile any obsolete external environment separately before an authorized restart. Existing P5.1/P5.6, live media, slow-extraction ownership, browser sandbox, legacy/workbook adoption and backup/cutover gates remain open.

## Master integration checkpoint

- [x] User explicitly authorized merging `fix/security-intake-foundation` into `master`. Fast-forward integration preserves the source history; update README status and clone instructions to the default branch. Retain the source branch, with no release/deployment, live configuration changes, paid calls or Google writes.
- [x] Fresh `python3 deploy/native-scanner/verify-checks.py` on the integrated source exited 0: typecheck/lint/build, **250 unit / 174 integration / 2 e2e** passed using disposable offline PostgreSQL 17. Known passing-fixture stderr remains; native-scanner and actual WhatsApp acceptance were not rerun.
- [ ] Master integration does not close production gates: slow-extraction lease ownership, browser sandbox, live attachment acceptance, legacy-record adoption and backup/restore/cutover remain separate work.

## Current-code GitHub snapshot verification (development branch only)

- [x] User authorized pushing the current code to the existing GitHub repository. Scope is `fix/security-intake-foundation`; no merge to `master`, release, deployment, live configuration changes, paid processing or Google writes.
- [x] Fresh unchanged `python3 deploy/native-scanner/verify-checks.py` exited 0: typecheck, lint, build, **250 unit / 174 integration / 2 e2e** passed on disposable offline PostgreSQL 17. Known passing allowlist fixture still emits `TypeError: pool.query is not a function`; this is not warning-free acceptance or a fresh native-scanner run.
- [x] Publication hygiene: exclude Python bytecode/cache directories; permanently mask operational business/admin phone numbers in pilot docs. Gitleaks v8.30.1 publication-preview scan found only a reviewed prose false positive (`headers/protections/allocator`), not a credential. Existing known production Sheet/root IDs were absent from the candidate snapshot; synthetic demo receipts are not production student records.
- [x] *(Resolved offline 2026-11-30 — see "Slow-extraction execution ownership" above; migration not applied live.)* **Known pre-live extraction defect, source-traced but not reproduced/fixed:** `handleDomainJob` uses a fixed 60-second lease without renewal; expired RUNNING jobs can be reclaimed while the original OCR/AI operation continues. Provider calls in `src/jobs/extract.ts` precede the final document-state check. Concurrent slow/retried executions may therefore duplicate paid calls despite persistence fencing. Financial reservations still apply; no budget-cap bypass demonstrated. Add a slow-provider/recovery regression and execution-ownership enforcement before full-live extraction. This development snapshot is not production-ready approval.

## Browser/container isolation checkpoint — 2026-11-27 (HOLD; owner declined deployment)

- [x] Built offline dedicated UID/GID20002 gateway candidate `sha256:c893f306aca81a28e12a69eeff2ea88f1eba0e16d047decf455baf353d9908a3`; removed explicit sandbox-disabling config flags without changing API/decrypt patches. Added inactive exact-image offline Compose, repeatable verifier and RED→GREEN isolation contract.
- [x] Fresh actual containment verifies read-only denial, capEff0, no-new-privileges1, seccomp2, denied mount/unshare, bounded writable /data128MiB and /tmp32MiB noexec/nosuid/nodev, no Docker socket, network-none only lo/own synthetic loopback. Exact-image gateway regression **11/11**, contract smoke pass, relay/profile/bridge **8 pass/1 optional skip**. Installed API/decrypt helper hashes unchanged. `python3 deploy/openwa/verify-isolation.py`, Compose config validation and git diff --check exit0. Verifier exit0 includes the expected blocked browser, NOT a successful sandbox launch.
- [ ] **Real sandbox-required Chromium startup BLOCKED**: exit1 `No usable sandbox!`; host/container userns EPERM, host AppArmor restricted userns=1, built-in Docker seccomp. No unsafe fallback or host policy relaxation. Choose a dedicated browser-capable host/VM or authorize narrow reviewed AppArmor/userns + seccomp policy, then prove actual driver launch/chrome://sandbox. Also review/remove installed core's certificate-error/site-isolation weakening defaults, which empty user args do not override.
- [ ] Operational network/relay migration and quota-bounded persistent profile UID migration are not implemented by the network-none ephemeral offline spec. Fresh OS/Chromium advisory assessment, combined resource acceptance, independent review and **new explicit deployment approval** remain gates; earlier suggested unsandboxed-risk acceptance is superseded by owner's hold. No live config/restart/deploy, account/session/secret mounts, sends/linking, paid/Google/financial/pricing/ledger work, OpenCode or commit. Worker/native20 evidence remains prior, not rerun. P2.6/P5.6/P6.4/P6.8 open.
- Exact commands, constraints, logs, image and remaining host choice: [OPENWA_BROWSER_ISOLATION.md](docs/OPENWA_BROWSER_ISOLATION.md).


## Encoded/absolute request-target admission repair — 2026-11-27

- Fixed confirmed raw-prefix bypass by gating **the entire Node HTTP listener**, without parsing/trusting request.url. Health/QR/dashboard/non-API requests now share the single slot and 10000ms lifetime too; they can receive429 while busy. Exact API original-version/hash and exact-once patch guards remain unchanged. Non-decrypt side effects are not cancelled/rolled back by the deadline.
- Rebuilt offline gateway: `sha256:1cea04067529d328df5b1e6643fff17b793b15d6e9044ae8c8c9aa57308c032b` (same local RepoDigest); supersedes vulnerable `e137b73a85c622562aa84eb2b525626dfc4a415a55acaf13e5f309f222aade52`. Corrected ordinary worker readback: `sha256:6ca19ee0ad8a4e4f1511af591e343a89262737a72b93551e039f73c75ce06a0a`.
- Real installed-server RED: encoded and raw absolute-form sendText first responses paused, canonical competitor returned200 instead of429. Both real native decrypt variants independently returned500 instead of gateway429 while upstream stalled (absolute-form rerun alone avoids cross-test old-helper retention). GREEN: **11/11** first image group = existing7 plus4 new regressions. Encoded/absolute decrypt each proves authenticated TLS/native Client/schema, upstream disconnect cancellation, inherited deadline/socket closure, paused15MiB DataURL admission429, and deadline recovery before receiver destruction. Contract smoke passed; relay/profile/state group **8pass/1 optional skip**.
- Fresh unchanged general offline harness exit0: typecheck/lint/build, **244unit/170integration/2e2e**. Fresh corrected-route full native worker exit0: **20cases**, real ClamAV/PDF/image/encrypted staging, EICAR/invalid/quota/consent/replay/outage/deadline checks. Available1740492KiB >= unchanged1550000KiB floor; scanner peak1106616320bytes. Exact current same-owner Hermes coding LSP identities983765/983777/983778/983791 verified before approved termination; all exited. No services stopped. Evidence readback cleanupVerified=true, pilotTouched=false, pilotIdsAndStartTimesUnchanged=true. This supersedes the latest memory blocker **for this executed corrected-worker gate**, not a real WhatsApp/CDN test or combined gateway/native topology.
- Exact rebuilt image audit readback: cached dependency-layer npm vulnerabilities{} / all severity counts0, all OpenWA packages5.14.1. No fresh registry audit, OS/Chromium audit or sandbox-risk acceptance. Installed lifetime helper SHA256 `b61bcc4386e5659516a961199945cbb62fc6a9c8584516a7f625f37f2c0da809`; installed API/decrypt artifact hashes otherwise unchanged.
- Logs/evidence under `/home/ubuntu/.hermes/cache/scratch/`: `po-path-{red,absolute-red,build,green,full-harness,full-native}.log`, `po-path-audit-contract.json`, `po-path-full-native.json`. Image tests network-none/read-only/nonroot with source-only and synthetic TLS mounts. Native harness uses disposable resources, no pilot DB.
- **Remaining approval blockers:** independent review of this exact patch/image and whole-listener availability tradeoff; separate container-root/Chromium-no-sandbox and OS/Chromium risk review; reviewed exact deployment/scanner signature snapshot/rollback plan. Actual WhatsApp/CDN compatibility remains unproven and requires separately approved developer-only staging and one harmless actual attachment. No deployment/restart/send/session/config/secret access, paid/Google/ledger/pricing work, OpenCode or commit. P2.6/P5.6/P6.4/P6.8 remain open.


## Independent corrected-route worker checkpoint — 2026-11-27 (offline only)

- [x] `python3 deploy/native-scanner/build-worker-local.py` exited0 after canonical gateway route correction; ordinary runtime image `paperoffice-worker-intake:local` read back as `sha256:6ca19ee0ad8a4e4f1511af591e343a89262737a72b93551e039f73c75ce06a0a`. Build log `/home/ubuntu/.hermes/cache/scratch/po-independent-route-worker-build.log`.
- [ ] Fresh full native acceptance remains **blocked**, not passed: `python3 deploy/native-scanner/verify-worker.py --openwa-developer --evidence /home/ubuntu/.hermes/cache/scratch/po-independent-route-full-native.json` exited1 before creating resources: **935552 KiB** available versus unchanged **1550000 KiB** floor. Evidence readback: zero cases/containers, cleanupVerified=true, pilotTouched=false, pilotIdsAndStartTimesUnchanged=true. Traceback `/home/ubuntu/.hermes/cache/scratch/po-independent-route-full-native.log`. TypeScript LSP processes have restarted (observed PIDs983777/983778 and typingsInstaller983791); none terminated, no service stopped, no admission weakening or images-only substitution. Prior20-case native pass remains historical and predates corrected-route worker rebuild.
- [x] Independently inspected exact gateway tag/RepoDigest: `sha256:e137b73a85c622562aa84eb2b525626dfc4a415a55acaf13e5f309f222aade52`; reran runbook's first built-image group as nonroot1000:1000, same network-none/read-only/512MiB/1CPU/64PID/cap-drop/no-new-privileges/file-size/tmpfs bounds and source-only/synthetic-TLS mounts, host100s deadline. Command inside image: `node --test --test-concurrency=1 /opt/openwa/checks/dependency-contract.test.cjs /opt/openwa/checks/decrypt-download.test.cjs /opt/openwa/checks/tls-download.test.cjs /opt/openwa/checks/api-lifetime.test.cjs /opt/openwa/checks/media-api.test.cjs /opt/openwa/checks/api-patch-guards.test.mjs`. Exit0, **7 tests passed,0 failed/skipped**, including actual installed API/native Client/schema/application adapter/authenticated decrypt/TLS and lifetime/cancellation/recovery. Log `/home/ubuntu/.hermes/cache/scratch/po-independent-route-gateway.log`. No real CDN/browser/session acceptance.
- [ ] Before any activation: resource-admitted unchanged full native rerun, parent independent security/deployment review, current accepted native signature snapshot/attestation and exact candidate/prior image/volume/loopback/rollback records; then **separate explicit owner maintenance approval** for developer-staging-only gateway + corrected API/worker/scheduler + isolated scanner/validator deployment and one manually sent harmless developer attachment/required consent replies. Keep allowlist/identity/consent/native quotas/encrypted staging; OCR/AI/Drive/Sheets/general intake remain disabled. No live config/secret/session access, deployment/restart/send, paid/Google/pricing/ledger work, OpenCode or commit occurred.

## Offline gateway download hardening — 2026-11-27 (no activation)

- [x] Read exact cached installed decrypt 5.14.1 CJS/ESM and client source; preserve all existing dirty work. Add exact-hash/version-guarded build-time patch and dependency-free downloader under `deploy/openwa/decrypt-download{.cjs,-patch.mjs,.test.cjs}`; Dockerfile applies to both module formats. No installed gateway mutation.
- [x] Bound encrypted payload (15 MiB+26), raw post-TLS HTTP octets (payload+64 KiB), headers (16 KiB), decoded size (15 MiB); reject compression/redirects/retries; restrict HTTPS exact CDN host; shared CJS/ESM single-active decrypt/no queue; monotonic 10-second overall deadline with upstream destruction/optional cancellation. Actual original crypto/MAC remains in use. This is not a response-lifetime semaphore or hard realtime CPU preemption.
- [x] Behavioral RED→GREEN against actual installed export in disposable network-none container, real loopback sockets/synthetic encrypted fixture: overflow/redirect policy REDs observed; final matrix passes valid 15 MiB, chunk/length overflow, timeout+socket closure, cancellation, concurrency/no-HTTP/release, URL/encoding/status, MAC/truncation. Second patch application fails closed. TLS transport is substituted with loopback HTTP for offline testing, not live CDN proof.
- [x] Fresh unchanged `python3 deploy/native-scanner/verify-checks.py` exit0: typecheck/lint/build, **244 unit /170 integration /2 e2e**; existing retired transport fixture stderr persists. Existing gateway tests **8 pass/1 skip**. Full log: `/home/ubuntu/.hermes/cache/scratch/po-gateway-hardening-full.log`; final isolated downloader log: `/home/ubuntu/.hermes/cache/scratch/po-gateway-hardening-download.log`. Prior full-native20 evidence remains prior, no new native/WhatsApp claim.
- [x] Advisory scope review: installed datauri CSS dimensions path imports image-size; normal datauri parser and actual decrypt/client base64 do not. Recursive pico-s3 dist search found no parser call; decrypt/pico-s3/datauri entrypoint loads populated no image-size/css cache entries. Broader session-sync load blocked by missing zstd binary; no global unreachability claim. Vulnerable image-size remains installed/unfixed; no hostile ICNS execution or online audit.
- [ ] Before activation: independent patch/security/dependency disposition, immutable full image rebuild + existing contract smoke, actual TLS/CDN compatibility and full-service response-retention/capacity acceptance, reviewed deployment/scanner/rollback plan; separate explicit live maintenance and single developer attachment approval. No sensitive activation, private config/secret reads, live requests/restarts, sends, paid/Google/ledger/pricing effects, OpenCode, commits/push.

Exact pins, reproducible command, evidence and limitations: [OPENWA_DEVELOPER_MEDIA.md](docs/OPENWA_DEVELOPER_MEDIA.md). Offline implementation required no new permission; previous request below is historical and superseded. P2.6/P5.6/P6.4/P6.8 remain open.

## Real developer attachment deployment review — blocked before activation (2026-11-27)

- [x] Read-only deployed contract/scope review: API/worker/scheduler remain `paperoffice-pilot:identity-fix`, messaging-only=true, sensitive-intake=false, developer allowlist configured, no isolated validator socket mount. Manually launched pilot containers have no Compose project config; `deploy/compose.native-intake.yaml` explicitly targets main Compose, not this pilot. Current installed image is not proof of new selector deployment. No private env/key/profile/message/DB reads or live configuration changes.
- [x] Confirm concrete gateway blocker from installed public package source: `@open-wa/decrypt` uses native fetch + unbounded `res.arrayBuffer()` without response-size bound, deadline, explicit redirect policy or consumer-disconnect cancellation; default non-OK retries=3. App-side download ceiling/deadline does not bound gateway allocation before scan/base64 JSON. Gateway has a 2 GiB whole-service ceiling on this 4 GiB host; bounded per-request/concurrency acceptance is missing. Installed `image-size@1.0.0` remains through session-sync/pico-s3/datauri; advisory reachability through exact decrypt path is unproven (decrypt does not directly call image-size). No online npm audit/update or gateway patch/restart.
- [x] Extend existing [OPENWA_DEVELOPER_MEDIA.md](docs/OPENWA_DEVELOPER_MEDIA.md), not another readiness framework: minimal service/flag/socket/signature prerequisites; private identifier source without its value; existing no-network checks/native preflight; single manual developer synthetic fixture, real consent and encrypted-hash/zero-extraction/write readback; bounded maintenance/rollback preserving DB, keys, objects and ambiguous jobs. Full-native 20-case offline pass above supersedes §11.24's historical memory blocker; actual WhatsApp remains unproven.
- [ ] Smallest next approval: offline gateway download/deadline/cancellation/concurrency hardening and dependency-reachability review against synthetic loopback only, no live secret/config access or restart. After closure, separate explicit maintenance approval covers API/worker/scheduler deployment plus new isolated scanner/validator (gateway rollout only if needed), unchanged developer allowlist/session, staging-only flags and one manually sent harmless attachment/necessary consent replies. No live intake should be activated while gateway bounds are missing.

Documentation-only slice; existing dirty work preserved. No coding LSP launch, paid call, Google write, pricing/ledger change, OpenCode, commit/push, WhatsApp send, migration, service restart, allowlist change or sensitive-intake activation.

## Native developer-worker gate unblocked after RAM cleanup — 2026-11-27

- [x] Owner approved temporarily stopping coding language servers only. Terminated five identified Hermes TypeScript/Pyright processes; all exited. No gateway, browser, WhatsApp, database or pilot service stopped. Available memory rose from approximately 799 MiB to 1726 MiB; native admission floor remained 1550000 KiB.
- [x] Executed `python3 deploy/native-scanner/verify-worker.py --openwa-developer --evidence /home/ubuntu/.hermes/cache/scratch/po-openwa-native-after-lsp-cleanup.json`, exit 0: **20 cases**, status passed, ordinary `node dist/worker.js` plus production runtime factory, signed synthetic native-v5 loopback intake, real native scanner/PDF/image validation and encrypted staging. EICAR quarantined; malformed/encrypted/over-page PDF and unsafe images denied; stale signatures, AV/parser outages, timeout, consent, allowlist/signature and replay boundaries exercised. Scanner peak 1099665408 bytes. No OCR/AI/sync/permanent writes.
- [x] Evidence read back: cleanupVerified=true, pilotTouched=false, pilotIdsAndStartTimesUnchanged=true. Post-cleanup available RAM approximately 1720 MiB. Historical low-memory refusals below are superseded for this executed gate; language-server restart may reintroduce memory pressure.
- [ ] Real WhatsApp attachment and reviewed deployed developer-only activation remain open. This was synthetic signed transport and loopback media, not a real WhatsApp send/download. No paid calls, Google writes, live config/restarts or pricing work.


## P2.6 developer-only OpenWA attachment seam — offline checkpoint (2026-11-27)

- [x] Inspect pending owner work and pinned v5 schema/API source: ordinary runtime uses Easy API, whose media is intentionally disabled; old session/media route is not upstream. Native attachments were incorrectly dependent on a legacy nested media block. No pricing work required.
- [x] Behavioral RED native metadata → `unsupported`; GREEN normalize native `isMedia`/top-level MIME/filename/caption without persisting keys/bytes. Preserve legacy metadata, authenticated session/identity/admission and current live policy.
- [x] Implement explicit loopback-only `OpenWaDeveloperMediaProvider` with mandatory developer phone-JID allowlist: documented bounded getMessageById lookup → exact inbound identity verification → decryptMedia POST → bounded canonical data-URL decode; separate 64 KiB metadata and bounded JSON/base64 ceilings, shared absolute timeout, no redirects/retries. Existing runtime factory deliberately unchanged; ordinary Easy API media remains disabled. Returned bytes are **not scanner-approved**.
- [x] Fresh unchanged `python3 deploy/native-scanner/verify-checks.py`, exit 0: typecheck/lint/build; **224 unit / 170 integration / 2 e2e** pass. New file has 4 tests including actual loopback HTTP decode/overflow/identity/redirect/stall and native metadata. Known unrelated passing retired transport `pool.query` stderr persists. `git diff --check` passed. Logs and exact evidence: [OPENWA_DEVELOPER_MEDIA.md](docs/OPENWA_DEVELOPER_MEDIA.md), `/home/ubuntu/.hermes/cache/scratch/po-openwa-media-{red,green,full}.log`, `po-openwa-native-envelope-red.log` in the same scratch directory.
- [x] Subsequent §11.24 closes ordinary runtime/factory developer-staging selection offline (not just a verification bootstrap). **Still open:** signed real v5 attachment → real native AV/PDF worker acceptance and gateway/deployed configuration review. No full extraction/save or real WhatsApp claim; **P2.6/P6.4/P6.8 stay unchecked.**

No pilot DB/config/restart, sensitive-intake activation, WhatsApp sends, paid calls, Google writes, financial-ledger changes, pricing-feature work, OpenCode, commit or push. Existing owner dirty work preserved. Paid balance remains zero authorization available (156 cents held per prior checkpoint); fixtures do not authorize live acceptance.


## Genuine connected live result — 2026-11-27 (supersedes historical pending gates below)

- [x] Owner explicitly approved the prior additional **56-cent** exact scope plus bounded ledger repair: forward migration `0009_financial_run_ceilings` permits immutable integer run ceilings 1–100; verification monthly cap explicitly 100→156, preserving old100 held. Restricted private pg_dump taken first; old run/reservation compared unchanged. Only existing `ocr_verification` ledger changed; app default monthly500 unchanged, no pilot DB/config/restart.
- [x] TDD RED on old fixed100 constraint; GREEN existing-data forward migration, smaller56 admission, concurrent monthly156 accounting and immutable approval checks. Established no-egress PostgreSQL17 full harness passed **typecheck/lint/build; 224 unit / 166 integration / 2 E2E**, exit0 (`po-56-full.log`). Existing unrelated passing retired transport fixture stderr persists.
- [x] Executed genuine approved connected passport/HSC slice: **2 one-page OCR calls + 2 gemini-3.1-flash-lite EU calls, zero paid retries, all HTTP200**. Actual OCR→Vertex candidates (not seeded)→student EDIT/CONFIRM→admin APPROVE→durable sync→real DEMO first save and second-document same-row update. Full raw provider bodies captured encrypted before parsing. Separate read-only verifier read exact row, two downloaded binary hashes and owner/country/folder ancestry; passed at 09:14:25Z.
- [x] Real artifacts: [Own DEMO row2, actual tab gid187870660](https://docs.google.com/spreadsheets/d/154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI/edit#gid=187870660&range=A2), [student folder](https://drive.google.com/drive/folders/1NLZbjGLSaeDk2vOJvscQX8dVHPEfaga8). Exact IDs, response IDs, usage and audit: `docs/GENUINE_CONNECTED_LIVE_ACCEPTANCE.md`, `docs/GENUINE_CONNECTED_LIVE_READBACK.json`.
- [x] Ledger readback: prior100 held unchanged; new run `bf882abd-5bb0-48d5-a447-7611b3ebf4fd` limit56/held56/spent0; monthly156/held156/spent0; **remaining0 cents**, final invoice unknown. No release, reset, extra approval or automatic re-run. Durable execution.claim and encrypted captures retained privately.
- [ ] P5.6's connected save/readback gate is complete, but its separate sandbox cleanup-test requirement remains open: real DEMO artifacts retained for parent/owner review, no delete/trash operation performed. No whole-PRD/P5.1/real-WhatsApp/scanner/deployed-worker acceptance claim; staged scanner admission and WhatsApp are explicitly fixture/recorded boundaries. No source student data, sharing changes, public intake, pilot restart, OpenCode, commit/push.

Earlier entries below are historical checkpoints, not current statements that approval/prices/model access/connected execution remain pending.

## Latest offline rerun and exact catalog prerequisite (2026-11-27)

- [x] Executed established `sudo -n docker` network-isolated PostgreSQL17 full harness and genuine CLI default preflight: typecheck/lint/build, **221 unit / 165 integration / 2 E2E passed**, exit 0. Log `/home/ubuntu/.hermes/cache/scratch/po-current-offline-final.log`. Existing passing retired transport `pool.query` stderr remains, not warning-free.
- [x] Tightened the existing actual-handler all-missing correction regression: replace the direct extraction stub with production `VertexAiRest` reading a saved explicitly synthetic HTTP JSON fixture, real disposable financial admission, awaited encrypted response capture/readback, one transmission, warning shown in actual outgoing preview, zero Drive/Sheets effects before confirmation, invalid/stale-token denial and EDIT recovery. Observed RED for absent capture, then full-suite GREEN. Other existing tests cover owner-separated destinations, same-row second-document save, partial-provider failure and cumulative holds. This is offline fixture evidence, never a recovered/live provider body.
- [x] After owner enabled Cloud Billing API, existing SA `cloud-billing.readonly` authentication and full bounded EUR catalog pagination succeeded: 11 pages, Vertex 10,270 SKUs, Document AI 25. Exact public catalog retained in `docs/EUR_PRICING_CATALOG.json`, selected SKU/tier/unit/as-of and quote math in `docs/EUR_PRICING_EVIDENCE.json`; prior SERVICE_DISABLED blocker resolved. No Cloud configuration write.
- [x] Resolve pricing/token gate: full documented 1,048,576-token pinned-model context is a tested alternative to the unproven byte/token attestation; retain separate 65,536-byte cap. Official generateContent guide confirms output cap includes thinking; MINIMAL does not disable it. Conservative per-call reservations 1 cent OCR / 27 cents Vertex; **explicit additional 56-cent scope proposed for two of each, not approved/provisioned**, quote expiry 2026-11-28T00:00:00Z. Read `docs/EUR_PRICING_HANDOFF.md` for exact approval request and caveats.
- [x] TDD RED→GREEN minimal context-quote contract and plan: typecheck/lint/build, **8 focused unit + 43 focused integration tests + no-network CLI preflight passed** in established network-isolated PostgreSQL17 harness. Log `/home/ubuntu/.hermes/cache/scratch/po-eur-pricing-checks.log`; no full-suite claim.
- [ ] Parent independent evidence/math/request review and explicit scoped owner approval, preserved ledger/mount/DB/evidence-retention/destination preparation remain gates. **No OCR/Vertex/countTokens call, Google write, new allowance, ledger change, live DB, restart, commit/push or OpenCode. Existing 100-cent hold untouched.**

## Genuine-provider connected acceptance readiness — no paid execution (2026-11-27)

- [x] Add default-no-network `scripts/genuine-connected-acceptance.ts --preflight` and production-auth/real-provider execution wiring, with explicitly separate offline contract tests. Propose exactly **two single-page OCR requests and two Vertex requests**, one Own synthetic passport/HSC journey; preserve existing synthetic-AI runner/evidence. Genuine output must supply identity and GPA/scale before actual EDIT/CONFIRM/admin APPROVE/durable sync; verify new DEMO tab, same-row second save, owner-root ancestry and uploaded bytes. No mock fallback or automatic paid retry. Full live journey remains unexecuted.
- [x] Fix future hash-only evidence loss: await full raw provider-body capture into existing encrypted private storage before parsing/status handling; capture OCR layout, Vertex usage/extra fields and error bodies, never OAuth tokens/authorization headers. Capture failure fails closed without retry; ambiguous/partial provider outcomes preserve financial holds. Persist evidence key separately outside Git; exclusive durable invocation claim denies concurrent/repeated CLI execution.
- [x] Reuse preserved cumulative financial ledger, explicitly reject prior OCR-only authorization, verify new exact-scope immutable approval and total quote fit; never provision allowance, reset/reconcile old holds, or route financial admission into the disposable app DB. Prior **100 cents HELD** remains unresolved. Current task made zero OCR/Vertex calls and zero real Google writes; no source Sheets, pilot DB, production restart, public attachments, sends, commit/push or OpenCode.
- [x] Retrieve current authoritative model/locations/thinking/pricing pages. Recommend **`gemini-3.1-flash-lite` GA / `eu` EU multi-region**, documented hostname `aiplatform.eu.rep.googleapis.com`, MINIMAL thinking, single candidate and 4,096 total generation ceiling. Deliberately reject retired 2.5 Flash-Lite. Production runtime now constructs documented multi-region/global endpoints. **EUR quote and additional allowance are pending**, not inferred from USD rates, promotions or the unresolved prior EUR1.
- [x] Close relevant review-warning gap: migration `0008_extraction_warnings` stores encrypted warning history per extraction revision, rendered on initial and corrected review. Historical NULL is explicitly not-captured, never backfilled as clean. RED observed for missing column, dropped actual outgoing MRZ warning, raw capture/persistence failure, thinking-bound omission and EU endpoint helper; GREEN verified via established `sudo -n docker`/no-egress PostgreSQL **17** harness: typecheck, ESLint, build, **221 unit / 165 integration / 2 E2E passed**. Existing passing retired transport fixture still emits `pool.query is not a function`; not warning-free. Log: `/home/ubuntu/.hermes/cache/scratch/po-genuine-readiness-final.log`.
- [ ] Parent independent verification, current account/IAM/billing/model access, defensible exact-scope EUR quotes covering complete input/schema + billed thinking, explicit bounded paid approval and **separately stated extra cumulative allowance**, approved isolated DB/private mounts/key retention and destination operations. No paid invocation before those gates. P5.6 remains open until genuine connected run and independent readback succeed.

Operator contract, source links, mounts, full scope and bounded approval handoff: `docs/GENUINE_CONNECTED_ACCEPTANCE.md`. Monetary handoff: verified conservative extra total **56 cents = 2×1 OCR + 2×27 Vertex**, proposed only, separate from the held 100 cents. Earlier pending EUR references below are historical and superseded by the verified pricing section above. No new allowance was created automatically.

**Version:** 3.0 | **Date:** 2026-11-18 (updated 2026-11-21) | **Status:** Implemented prototype under audit remediation; historical phase completion does not establish production readiness. Live sandbox, runtime hardening, acceptance gaps and VPS deployment remain open.

## Short-lived token-file verification — synthetic only (2026-11-27)

- [x] Add explicitly selected `ShortLivedFileTokenProvider` and isolated `buildVerificationOcr`; no production startup selector/SA-loader changes, fabricated SA JSON, refresh, automatic retry or Workspace/messaging construction. Strict private ownership/modes, descriptor-relative no-symlink bounded regular-file reads, one-hour/explicit-expiry bounds and fixed secret-free errors; OCR revalidates after durable admission and retains holds on failure.
- [x] Exact owner target documented: project `clever-rite-515818-b7`, processor `6b43766029d02cb3`, location **europe-west2**, endpoint `https://europe-west2-documentai.googleapis.com`. Supersede old `eu` creation instructions. Token destination `/home/ubuntu/.config/paperoffice-verification/access-token.txt` (file 0600, private parent 0700), approximately one-hour lifetime from issuance; actual credential transfer/auth still pending and not inspected/consumed.
- [x] RED→GREEN provider/factory/revalidation tests including removed-hook regression prove real denial before synthetic transport. Existing `sudo -n docker` offline harness, disposable PostgreSQL 17: **typecheck/lint/build passed; 208 unit (19 new token), 138 integration (10 new token), 2 e2e passed**. Full log `/home/ubuntu/.hermes/cache/scratch/po-token-verified.log`. Existing unrelated passing fixture still emits `pool.query is not a function`; not a warning-free claim. Details `docs/TOKEN_FILE_VERIFICATION.md`.
- [ ] Live auth check belongs to the parent/operator after secure transfer. **No paid call, Google write, live migration/restart, attachment activation or key generation performed.** `0007_financial_runs`/100-cent authorization remains implemented, not live-active. Trusted prices, exact version/model, approved isolated migration/run provisioning and existing safety gates remain open.

## Cumulative controlled-run guard — implemented, not deployed (2026-11-27)

- [x] Add `0007_financial_runs`: operator-provisioned immutable authorization UUID/evidence and fixed 100-cent cumulative ceiling; atomic monthly+run held/spent admission, attributed reservations and full-debt idempotent reconciliation with existing global freeze. Run capacity does not reset at month rollover; unresolved prior-period holds still deny.
- [x] Wire `PAID_RUN_AUTHORIZATION_ID` through full-live runtime to the same OCR/AI per-HTTP-attempt guard; missing/malformed/unknown authorization denies, no controlled-mode downgrade flag. Mock/messaging-only remain independent. No runtime auto-provisioning or configurable run ceiling.
- [x] TDD RED observed in isolated PostgreSQL 17 for missing ledger, missing transport propagation, missing runtime requirement, and independent-process fixture; GREEN verified. Existing schema-count fixtures updated for the new table. Full offline harness passed typecheck/lint/build, **189 unit, 128 integration, 2 e2e tests**, including 8 cumulative-run tests and existing 32 financial tests. Existing unrelated passing unit fixture still emits `pool.query is not a function` stderr. `git diff --check` passed. Evidence: `docs/FINANCIAL_RUN_EVIDENCE.md`.
- [x] Document supplied project/API/runtime-account screenshot evidence, scoped Cloud Shell next commands and keyless-auth recommendation in `docs/SCOPED_CLOUD_NEXT_STEPS.md`. No Cloud write performed; production loader remains private-key-only. The subsequent token-file slice above supplies the separately tested isolated runner, not unattended production ADC.
- [ ] Activate nothing yet: secure Cloud authentication, exact processor/model/region, reliable conservative EUR pricing, explicit isolated migration/run provisioning and all pre-existing gates remain required. **No live migration, restart, attachment, Google mutation or paid transmission occurred.**

## Controlled live OCR/AI preflight — access-blocked (2026-11-27)

- [x] Record session-only authorization: at most 100 EUR cents cumulative across OCR+AI, not per call. No global memory/policy change or implicit shared migration approval.
- [x] Run `python3 scripts/controlled-live-preflight.py`: exit 2, `BLOCKED_NO_PAID_TRANSMISSION`. Existing Workspace token lacks Cloud/billing scopes; no configured pilot Cloud credential/project/processor/model, standard ADC or gcloud found. OAuth client project ID is not billing verification.
- [x] Read private pilot safety configuration without printing secrets: messaging-only true, sensitive intake false, recipient allowlist configured. Preserve dirty work; zero paid transmissions, Google writes, shared migrations, service restarts or OpenCode calls. `git diff --check` passed.
- [ ] Secure existing restricted Cloud credential and exact processor/model; read-only billing/API/IAM verification; trustworthy conservative EUR whole-request pricing/FX bounds; isolated durable 100-cent cumulative session guard is now implemented/proven synthetically (section above), but not activated. Existing 500-cent monthly guard alone is not sufficient. Secure authentication, pricing and explicit activation gates remain open; no full-system success claimed.

Exact discovery limits, reproducible command and unblock requirements: `docs/CONTROLLED_LIVE_PREFLIGHT.md`.

## Durable paid OCR/AI authorization — local implementation verified (2026-11-27)

- [x] Add migration `0006_financial_guard`: PostgreSQL atomic reservations for spent + held, integer EUR cents, default application monthly ceiling 500 (cannot configure above 500), independent-worker serialization and one-shot durable UUIDs. UTC authorization period stays attached to each attempt; unresolved old-period liabilities block rollover.
- [x] Wire the actual Document AI/Vertex REST transport paths, including every HTTP retry. Missing guard/DB/trusted EUR whole-request quote, expired/mismatched pricing or unsupported page/token bound denies before paid transport. Production OCR repeats configured isolated/native preflight; Vertex sends explicit generation ceilings. Deterministic classification remains local; mocks and messaging-only startup remain safe without pricing/Google credentials.
- [x] Keep ambiguous and successful responses held until final cost/proven-no-charge evidence; no timer, STOP, pause or retention refund. Add operator-only evidence reconciliation CLI with idempotency/readback. Record full confirmed underquoted cost/debt and freeze future requests; observed provider page/token bound violations also freeze, with no automatic unfreeze.
- [x] Isolated synthetic verification through existing `python3 deploy/native-scanner/verify-checks.py` (`sudo -n docker`, disposable PostgreSQL 17, no pilot): typecheck/lint/build passed; **185 unit, 120 integration (32 financial), 2 e2e tests passed**. Concurrency includes independent processes and SERIALIZABLE transactions; retry/lost-response/UTC-boundary/retention/CLI regressions exercised. `git diff --check` passed. Existing passing unit fixture still emits `pool.query is not a function`; see evidence, not a warning-free claim.
- [ ] Before any paid activation: reviewed reliable conservative EUR whole-request quotes, exact processor/model/token contract and expiry, confirmed billing currency/credit assessment (no assumed free allowances), approved migration/evidence retention/backup continuity, resolved old holds/debt and separate activation approval. **€5 is an application authorization ceiling, not a provider invoice guarantee**; taxes, billing variance and broad multi-project/other-user Cloud spend are not controlled. If a defensible upper bound is unavailable, leave paid calls denied.

Exact scope, file manifest, commands/results and remaining gates: `docs/FINANCIAL_GUARD.md`, `docs/FINANCIAL_GUARD_EVIDENCE.md`. No paid/live Google acceptance, API/billing change, service restart, attachment/timer activation, OpenCode, commit or push was performed. Existing dirty work was preserved.

## Audit remediation — security foundation

Local development branch: `fix/security-intake-foundation`. See `docs/DEVELOPMENT_ROADMAP.md` for the remaining delivery sequence.

Implemented and exercised locally:
- Only the selected WhatsApp provider's webhook GET/POST routes are registered; nonselected routes return 404.
- Meta authentication rejects empty, whitespace-only and `replace_me` secrets/identifiers/verification tokens.
- Real media admission requires the feature flag, privacy acknowledgement and active originating-contact consent.
- Queued ingest/extract recheck consent before download or staged-byte access; production worker passes its configured sensitive-media flag.
- OpenWA/retired transport HTTP fixtures explicitly grant consent rather than bypassing the policy.

Fresh verification: typecheck, lint, build and `test:all` passed; 93 unit tests, 66 integration tests and 2 E2E tests. Integration used isolated synthetic PostgreSQL 18.6, not the target PostgreSQL 17. New regressions were observed failing before implementation. Independent review identified a missing user-facing consent prompt; that regression is fixed and independent re-review passed with no remaining blockers in this slice. Onboarding now explains `CONSENT_SENSITIVE` and STOP before soliciting a passport, and early consent resumes the pending onboarding question. No live provider calls, real student records, deployment, commits or pushes.

Remaining boundaries: these checks occur at job start and cannot recall a provider request already in flight when consent is withdrawn. Blocked jobs currently return without provider access; a general explicit policy-blocked/reconsent recovery lifecycle remains future work. Other audit findings are not marked fixed by this slice.

## 1. Instructions for the coding agent

Read `PRD.md`, `ARCHITECTURE.md`, `DATABASE.md`, and this file in that order before writing code. PRD wins for business behavior; architecture/database specify proposed technical implementation. If contradictory, identify conflict and request owner decision rather than silently invent business rules. The latest WhatsApp-first, per-document architecture supersedes every earlier design. Build only the current task slice; do not generate the entire project in one untested change. Update checkboxes and test results only after actual verified completion. Do not assume credentials, account eligibility, or free tiers.

- WhatsApp transport was switched by owner decision (2026-11-22) from retired transport/Meta to the self-hosted **OpenWA** gateway (`WHATSAPP_PROVIDER=openwa` default) after the retired transport sandbox never delivered inbound events. OpenWA is an unofficial WhatsApp Web/Baileys gateway, not an official Meta Cloud API: the owner accepted the account-restriction/ban risk and chose the existing business number. The retired adapter is now removed; Meta remains available as an optional fallback. User wants direct WhatsApp files and no upload webpage. Implement the sensitive-media policy gate in runtime configuration, use synthetic fixtures, and never collect unredacted real passports/IDs in tests. No silent secure-link alternative.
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

- [x] P0.1 Superseded: retired transport removed; OpenWA is the selected channel.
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
- [x] P5.6 Live sandbox vertical slice with approved synthetic docs: passport → admin approval → row + folder → second doc → same row; inspect Drive and Sheet readback. Record IDs and test cleanup (non-sensitive sandbox only). **2026-11-27: genuine OCR/Vertex connected slice, IDs and independent live row/binary/ancestry readback passed (`docs/GENUINE_CONNECTED_LIVE_ACCEPTANCE.md`). 2026-12-01: live reversible DEMO cleanup + readback verified across all 3 synthetic DEMO sets (5 Drive items trashed, 4 Sheet rows cleared, header rows intact).**

### P5.1/P5.6 local owner-routing subset (2026-11-27; not live acceptance)

- [x] Strict explicit `OWNER_SHEETS_ROUTES_JSON` keyed only by PRD `Own`/`Mukter`, distinct spreadsheets; full-live production factory → processor → sync wiring, no global/source-Sheet fallback. Preserve exact stored Drive roots on empty startup configuration. No assumed mapping from the user's “direct” label.
- [x] TDD-observed unsafe-route, cross-owner global-Sheet, foreign-parent Drive lookup and complex-tab A1 REDs before fixes. Sync fails closed before provider calls for missing approval/inactive/unknown owner, missing/shared root, changed spreadsheet/tab or conflicting folder receipt.
- [x] Real handler → admin approval → durable job → processor → production REST adapters → loopback fake Google, isolated PostgreSQL 17: both owners route to separate synthetic spreadsheets/roots; each retains row 2 for second document and Sheets-failure retry without duplicate files/rows; unauthorized/conflicting approvals cannot change assignment; global synthetic source adapter receives zero HTTP calls. Confirmations/second-document inputs are seeded; this is not a new OCR/real-webhook/independent-worker/live-Google claim.
- [x] Fresh unchanged `python3 deploy/native-scanner/verify-checks.py` exit 0: typecheck/lint/build, **214 unit / 160 integration / 2 e2e** pass. Known unrelated retired transport fixture `pool.query` stderr remains. Exact commands, REDs, changes and limitations: [OWNER_ROUTING_SYNTHETIC_ACCEPTANCE.md](docs/OWNER_ROUTING_SYNTHETIC_ACCEPTANCE.md).
- [ ] Owner approval/configuration of exact DEMO roots/spreadsheets/tabs, meaning of “direct”, restricted Workspace access, headers/protections/allocator and any migration, then separately authorized real-Google synthetic readback/cleanup. **P5.1 and P5.6 remain unchecked.** No real IDs/records queried, paid calls, Google writes, live config changes, pilot restarts, attachments, financial/auth/verification-script edits, commit or push.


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

## 11.9 OpenWA transport switch (2026-11-22)

Owner selected OpenWA (`https://github.com/rmyndharis/OpenWA`) as the WhatsApp transport and asked for it to be implemented and pushed before VPS provisioning. retired transport inbound delivery had never arrived in the local sandbox, so the transport was replaced while keeping all domain logic, business rules, and existing provider tests.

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
| `npm run test:integration` | 20 files / 58 tests passed (real PostgreSQL 17 + fake OpenWA/retired transport/Meta/Google servers) |
| `npm run test:e2e` | 1 file / 2 tests passed |
| `npm run test:all` | 138 tests passed in sequence |

Known limitations, recorded honestly:
- OpenWA is an unofficial WhatsApp Web/Baileys gateway. Account restriction or ban remains possible; the owner accepted that risk and chose the existing business number.
- OpenWA exposes no interactive quick-reply send. Buttons are rendered as a numbered text list; the current workflow sends text commands.
- retired transport/Meta approved templates are not available. Template messages degrade to plain text; the outbox service-window policy still applies.
- Inbound media requires OpenWA to retain the message bytes; a message with no stored media cannot be staged.
- Local live OpenWA inbound verification passed (2026-11-23, `PROVIDER_MODE=mock`): linked WhatsApp session reached `status=ready`, signed webhook deliveries (`test`, `session.status`, and real `message.received`) verified HMAC-SHA256 + `OPENWA_SESSION_ID` (`HTTP 200 OK`), persisted `contacts`/`applications`/`inbound_messages`, executed `pg-boss` `dispatch` jobs to `SUCCEEDED`, and queued `PRIVACY_NOTICE` in `outbox`.
- Live outbound delivery (`PROVIDER_MODE=live`), real Google Cloud/Workspace credentials, and OVH VPS deployment remain unverified and are the next VPS step.

## 11.10 Verified controlled VPS messaging pilot (2026-11-26)

This current evidence supersedes earlier statements that all VPS deployment and live outbound remain unverified. It does not supersede the production acceptance gates or mark whole phases complete.

Verified in the separate developer-only, messaging-only pilot:
- Persistent PostgreSQL, API, worker, scheduler and private OpenWA gateway running; selected-provider HMAC relay and unsigned-callback rejection exercised.
- Authenticated provider phone↔LID mapping independently verified and protected session-pinned binding deployed. A shared vCard alone was not accepted as identity proof. Logical session-label pinning does not automatically detect same-label account/profile replacement; reverify bindings after relinking/replacement.
- Actual inbound processing, durable inbox/outbox and real outbound readback exercised. Before the restart drill: six inbox records, one contact, five SENT outbox records, each with one attempt. Provider readback matched exact IDs/approved recipient and showed ack=3 for all five existing replies.
- Duplicate inbound replay produced no duplicate send. The earlier ambiguous new-chat send was not blindly retried.
- Controlled gateway/API/worker/scheduler restart recovered the existing linked profile without QR; mapping was reverified, and inbox/outbox/send-attempt state remained unchanged. Gateway restart policy read back as unless-stopped; Docker enabled at boot. Full host boot and fresh post-restart messaging remain unverified.
- AES-GCM encrypted database backup restored successfully into isolated disposable PostgreSQL: 30 public tables read. Tamper rejection and stale-backup failure exercised. Daily local backup and minute health timers installed/enabled; exact services returned success. Same-host DB backups are not off-host disaster recovery or complete file/key/profile backup.

Evidence: docs/PILOT_OPERATIONS.md and private scratch reports paperoffice-contact-binding-evidence.json, paperoffice-restart-recovery-evidence.json. Focused binding/unit checks passed; these are not a fresh complete release suite.

Still disabled/unverified: paid OCR/AI, real student sensitive intake, document download/scan through live WhatsApp, owner-specific demo destination routing, permanent Google writes, full synthetic document vertical slice, external alerts, independent off-host backup/key escrow, full reboot/load/recovery matrix and production launch. Public HTTPS intentionally returns maintenance 503; no student upload website is specified. Keep LIVE_MESSAGING_ONLY=true and DIRECT_SENSITIVE_MEDIA_ENABLED=false in the existing pilot until a separately verified media mode is approved.

Next authorized build slice: safe bounded media intake/scanner and PDF validation with synthetic files, fail-closed limits and isolated execution. Do not mark P2.6/P6.4/P6.8 complete until their exact acceptance criteria have real evidence; do not enable paid providers or Google mutations as a side effect.

## 11.11 Bounded native-scanner acceptance slice (2026-11-26)

Synthetic-only, isolated verification; no live config changes, deployment or pilot restarts. Preserve the messaging-only pilot settings from §11.10. No paid extraction, real documents or Google mutations.

Verified exact scope:
- Test-first native byte admission and configured runtime limits, parsed qpdf PDF page maximum (including compressed object streams), explicit encrypted-PDF rejection, scratch free-space reserve and one concurrent scan per scanner instance.
- Real ClamAV/qpdf accepted harmless PDF/PNG fixtures and rejected standard harmless EICAR, malformed/over-page/encrypted PDFs; missing scanner/validator and timeout fail closed. Actual stageMedia→native scan→encrypted storage→isolated PostgreSQL exercised without extraction/permanent side effects, including scratch-storage denial.
- Fresh checks: typecheck/lint/build pass; unit 22 files / 167 tests; integration 23 files / 78 tests; e2e 1 file / 2 tests; native 2 files / 9 tests passed. Unit suite retains an unrelated retired transport fixture stderr TypeError; details in evidence.

Evidence and exact commands: `docs/BOUNDED_NATIVE_SCANNER_EVIDENCE.md`. Successful native AV used explicitly configured clamscan in an isolated container; default clamdscan daemon availability/packaging is not verified. Streaming downloads, whole-staging quotas, global scanner coordination, image decompression limits and deployment isolation remain open. P2.6/P6.4/P6.8 are not marked complete; this is not approval to enable media mode or a full synthetic Google-save vertical slice.

## 11.12 Private scanner daemon packaging and recovery verification (2026-11-26)

Verified packaging-only continuation; no pilot/host service changes or deployment, paid providers, Google mutations or real documents. Existing messaging-only settings, allowlist, timers and backups remain untouched.

- [x] Package a standalone least-privilege ClamAV daemon plus qpdf/client tool image offline from selected installed native tools/libraries and public verification certificates. Private Unix socket + forced INSTREAM, no TCP/published port/network, no shared plaintext scratch or secrets, bounded scratch/process/CPU/memory/file sizes.
- [x] Investigate default-path outage before changes: host daemon had been cleanly stopped by systemd at 07:40 UTC; binary existed, socket absent. No host daemon restart performed.
- [x] Run real packaged clamdscan/qpdf synthetic PDF/PNG, safe EICAR, malformed/encrypted/over-page PDF, missing validator and timeout checks. Production runtime factory acceptance went RED with SCANNER_UNAVAILABLE before packaging, then GREEN. SIGKILL outage denied through the runtime factory and existing native test; explicit disposable restart recovered with same stale socket volume. Seven-day signature expiry denied both calls against an already-loaded engine and daemon startup.
- [x] Fresh isolated typecheck/lint/build pass; unit 22 files / 167 tests pass (existing retired transport fixture TypeError stderr remains). Native startup phase 8 passed / 1 intentionally deferred to outage, then individual outage/recovery/freshness assertions passed. UID/GID 1000, socket 0660 and scratch 0700 read back; latest daemon cgroup memory peak 1126928384 bytes. Disposable containers/socket volume cleanup verified. Compose config and git diff whitespace checks pass.

Artifacts and exact reproduction/evidence: `deploy/native-scanner/{Dockerfile,build-local.py,clamd.conf,clamdscan,compose.yaml,verify.py}`, `tests/native/packaged-scanner.test.ts`, `docs/PACKAGED_NATIVE_SCANNER.md`. The standalone service template is not included by pilot Compose. No database integration/e2e rerun in this packaging-only change.

Still open: actual full application entrypoint/container wiring (ordinary runtime image still lacks these tools), no-secret remote PDF-validator boundary in a future live worker, enforcing native-only full-live configuration, approved signature updater/alerts, automatic unhealthy-container recovery, clean-host/boot/load benchmarks, global admission/quotas and streaming. Only production runtime **construction** was exercised here, not a full deployed worker. P2.6/P6.4/P6.8 remain unchecked; no authorization to enable media mode.

## 11.13 Actual ordinary-image worker / isolated AV+PDF integration (2026-11-26)

Resumed interrupted work and verified the actual `node dist/worker.js` container, not merely runtime factory construction. This supersedes the application-wiring/native-enforcement deferrals in §11.12; historical packaging evidence remains distinct.

- [x] Bytes-only bounded Unix transport to a no-network/no-secret native validator; real clamd INSTREAM and qpdf remain outside the credential-bearing worker. Attachment-enabled full-live config requires native mode and an absolute validator socket; messaging-only exemption remains. Opt-in base-compose override leaves pilot settings untouched.
- [x] Ordinary runtime Dockerfile built from selected source-only context. Actual handler → durable job → pg-boss → separate built worker → production media adapter → isolated AV/qpdf → encrypted staging tested with synthetic loopback provider and fresh disposable PostgreSQL/queue/storage. Deliberate absent-validator RED produced RETRY instead of expected SUCCEEDED; rebuilt GREEN passed.
- [x] Twelve actual-worker cases: valid PDF/PNG and recovered PDF staged/encrypted; EICAR, malformed, compressed over-page, encrypted and oversize PDFs quarantined; stale loaded-engine signatures, AV outage, hung validator deadline and PDF-service outage denied with RETRY and no staging objects. Exact unsafe classifications asserted. Zero extraction/sync jobs and zero extraction/Drive-folder/Sheets-row/sync records throughout.
- [x] Read back native-container mount/env/network/least-privilege limits; no app secrets/repo/staging/Docker socket/public ports in scanner/parser. Verified exact disposable cleanup and unchanged live pilot IDs/start times. Live readback: messaging-only true, sensitive attachments false, developer allowlist configured. No real documents, paid OCR/AI or Google writes; billing alerts are not a cap.
- [x] Fresh reproducible combined checks: typecheck/lint/build pass; unit 23 files / 171 tests, integration 23 files / 78 tests, e2e 1 file / 2 tests. Existing unrelated retired transport fixture TypeError stderr remains. Compose render and diff whitespace checks pass. Daemon peak 1037213696 bytes; paused-service denial 26.97 seconds including harness overhead, not a load benchmark.

Artifacts/reproduction: `docs/WORKER_NATIVE_INTAKE.md`, actual `docs/WORKER_NATIVE_INTAKE_EVIDENCE.json`, `deploy/native-scanner/{build-worker-local.py,Dockerfile.validator,validator-package.json,verify-worker.py,worker-intake-harness.mjs,verify-checks.py}`, `deploy/compose.native-intake.yaml`, `src/security/{isolated-scanner.ts,validator-service.ts}`, `src/validator.ts`, and transport/runtime/config tests. No commit/push or live deployment/restart.

Still open: streaming download/encryption, persistent global/contact quotas and cross-worker reservations, image decompression/structure bounds, real OpenWA media acceptance, signature update/alert automation, clean-host/boot/load/exhaustion acceptance, paid-services hard cap and separately approved full Google-save/live rollout. P2.6/P6.4/P6.8 remain unchecked. Do not enable attachments or remove live messaging-only/developer restrictions from this result.

## 11.14 STEP ONE — bounded binary media downloads (2026-11-26)

- [x] Shared streamed HTTP byte admission rejects advertised oversize before body consumption and enforces a running decoded-byte ceiling even with missing/lying Content-Length. Configured MAX_FILE_BYTES is supplied by stageMedia to Meta/retired transport/legacy OpenWA binary downloads. Full buffering is now bounded; streaming encryption is not implemented.
- [x] Absolute download deadline across redirects/body/retries; cancel rejected streams and refuse native timeout restart. Oversize quarantines before scanner/storage; timeout remains RETRY with no objects. Protect authenticated redirects against origin/downgrade/userinfo leakage; legacy OpenWA refuses redirects. Current Easy API media stays disabled, no fabricated base64 contract.
- [x] Test-first header/adapter/timeout/redirect RED→GREEN; old actual-worker image RED consumed 1048581 header-advertised bytes instead of zero. Rebuilt ordinary worker GREEN passed four isolated real HTTP cases: header early denial, chunked cancellation, gzip decoded overflow, stalled-body timeout. Actual handler + PostgreSQL 17 + pg-boss; no staging/extraction/Google records. Cleanup and exact pilot ID/start-time invariants verified.
- [x] Fresh isolated typecheck/lint/build; unit 24 files / 183 tests; integration 23 files / 78 tests; e2e 1 file / 2 tests; diff whitespace pass. Existing unrelated retired transport fixture TypeError stderr remains.
- [ ] Fresh combined native/download 16-case run: blocked by unchanged 1550000 KiB memory admission floor. Used explicitly scoped --downloads-only actual-worker topology with native validator absent; no new successful native staging claimed. Prior 12-case native evidence remains historical.

Evidence, exact commands and blockers: `docs/BOUNDED_DOWNLOADS.md`, actual `docs/BOUNDED_DOWNLOAD_EVIDENCE.json`. Preserve messaging-only true, sensitive intake false and developer-only pilot. No live restart/config writes, real documents, paid calls, Google writes, commit or push. P2.6/P6.4/P6.8 remain open.

Next numbered gates: **2** persistent global/contact quotas and distributed reservations/crash cleanup; **3** isolated image decompression/structure bounds plus signature-update/alert operations and capacity acceptance; **4** durable application **€5 reservation cost guard BEFORE paid OCR/AI** (free-trial billing alerts are not a cap; billing linkage unverified); **5** current real OpenWA media acceptance, fresh combined native matrix and separately approved synthetic Google-save/live rollout. This completes only STEP ONE's bounded-download slice, not the whole stage.

## 11.15 STEP TWO — durable staging quotas and isolated image decompression safeguards (2026-11-26)

This authorized synthetic/local slice combines persistent quota admission with image bounds; it supersedes only those deferrals in §11.14, not the broader release gates.

- [x] Durable PostgreSQL ciphertext reservations before media resolution/download; global/contact bytes and file counts, shared pending-operation cap, physical orphan/partial inventory and disk reserve checks before admission and final storage. Production worker/config wired. Stored charges persist across restart; no age-only release of stored files.
- [x] Fenced unique-generation finalization and idempotent orphan/partial cleanup before charge release. Scheduled reconciliation, completed-staging replay reuse, existing original migration charges, derivative OCR storage reservation/cap and expired/post-sync derivative cleanup. Referenced unresolved sync bytes remain held. A storage reservation is not a financial cost guard.
- [x] Separate secret-free/no-network PNG/JPEG validation, actual Pillow verify + decode, single-frame/dimension/pixel/raster policy, strict bounded exact PNG inflation/CRC/structure and OS CPU/address-space/wall-clock/output limits. Worker has no hostile image parser. Tiny-header/excess-IDAT fixture was observed accepted by Pillow alone, then rejected by the new bounded reader; headers alone are not a decoded-memory proof.
- [x] Observed behavioral RED→GREEN for missing decoder, pending-file accounting, shared concurrency, replay/quota reuse, repeated delete, disk-reserve deterioration, derivative admission/retention and excess PNG inflation. Real independent-process admission/restart and SIGKILL-before-metadata cleanup tests pass with isolated PostgreSQL 17; harness PID pressure resolved without raising resource caps.
- [x] Fresh `python3 deploy/native-scanner/verify-step-two.py`: offline ordinary-worker/validator builds, typecheck/lint/build, **184 unit / 88 integration / 2 e2e** pass; **9** isolated real image fixtures pass; **8** actual-worker image/quota cases and **4** actual-worker HTTP download regressions pass. Existing unrelated retired transport fixture TypeError stderr remains. Valid PNG/JPEG ciphertext round-trips; malformed/huge/raster-budget/excess-IDAT inputs quarantine; quota saturation returns RETRY before any provider GET. Zero extraction/sync/permanent records in actual-worker slices. Exact disposable cleanup and unchanged pilot IDs/start times verified; live selected-field readback retains messaging-only true, sensitive intake false and developer allowlist.
- [ ] Fresh full native AV/PDF/signature + image/download matrix: blocked by unchanged **1550000 KiB** memory floor (latest readback **1343016 KiB** available after refusal). No floor reduction, pilot stop or host service change. The explicitly scoped image-only topology uses `/bin/true` solely as an AV fixture plus the real isolated decoder; it is **not** a fresh native AV/signature acceptance. Download-only topology has no validator. Historical native evidence remains historical.

Artifacts and exact commands/limits/REDs: `docs/STAGING_IMAGE_SAFETY.md`, actual `docs/STAGING_IMAGE_EVIDENCE.json`, `migrations/0005_staging_quota.sql`, `src/repositories/staging-quota.ts`, `deploy/native-scanner/{image-validator.py,build-image-tools.py,verify-images.py,verify-step-two.py}`, production media/extraction/retention/config/worker/scheduler wiring and regression tests. Preexisting dirty changes preserved; no commit/push or live deployment.

Still open: fresh full native matrix, power-loss/DB-failover/reboot and representative shared disk/WAL/load/exhaustion acceptance, production artifact/update review and signature-update/expiry alert operations, streaming encryption/key recovery, current real OpenWA media contract, durable **€5 pre-paid OCR/AI** reservations/reconciliation and billing-linkage verification, approved Google-save synthetic slice and separate rollout authorization. No real documents, paid calls or Google writes occurred. **P2.6/P6.4/P6.8 remain unchecked; do not enable attachments or relax the live pilot from this result.**

## 11.16 Overnight checkpoint — fresh combined native matrix (2026-11-26)

This supersedes the memory-blocked fresh-matrix status in §11.14/§11.15 only. Prior evidence is preserved. No production-readiness or broad phase completion claim.

- [x] Fresh combined actual-worker acceptance using the existing local evaluation images: `python3 deploy/native-scanner/verify-worker.py --evidence /home/ubuntu/.hermes/cache/scratch/paperoffice-overnight-20261126/full-native-evidence.json`. All **23** cases passed: PDF/PNG/JPEG staging, malformed/oversize/encrypted/compressed-page/EICAR/image-inflation denials, aggregate quota admission, HTTP header/chunked/gzip/stall bounds, stale signatures, AV outage/recovery, validator deadline and parser outage. Available memory was **2029896 KiB**, above the unchanged **1550000 KiB** floor. Scanner peak **1142861824 bytes**. Disposable cleanup and exact pilot ID/start-time invariants passed; no extraction/sync/permanent records. This was not a fresh image build or clean-host deployment acceptance.
- [x] Independent fresh `python3 deploy/native-scanner/verify-checks.py`: typecheck/lint/build, **184 unit / 88 integration / 2 e2e** passed with isolated disposable PostgreSQL 17 and no external provider calls. The known unrelated retired transport fixture `TypeError: pool.query is not a function` still appears in stderr; it was not hidden or fixed. `git diff --check` passed before this documentation-only update.
- [ ] Signature-update/alert coding slice did not complete. Sanitized code-only OpenCode canary exercised a real Node assert and exited successfully after increasing its per-file sandbox ceiling from 16 MiB to 64 MiB. The first coding worker found Python absent in its selected Node sandbox and then exited **137 (SIGKILL; cause unverified)**. No files changed in its copy, no implementation or RED/GREEN claim, and no patch was promoted. The run stopped conservatively rather than increasing memory/process caps or claiming unattended readiness. No explicit provider rate-limit response was observed. No second coding slice or cooldown was started.

Durable checkpoint/report: `/home/ubuntu/.hermes/cache/scratch/paperoffice-overnight-20261126/` and `/home/ubuntu/.hermes/cache/scratch/paperoffice-overnight-report.md`. Existing tracked changes were snapshotted privately before model access; baseline source hashes showed no original drift before this entry. Free-model access was restricted to five reviewed code files in a Docker sandbox, without `.env`, Git, credentials, evidence, student files or Docker socket. No secrets were supplied, no packages installed, no persistent approvals changed, no live service/config/public endpoint changes, commits or pushes.

Remaining (historical checkpoint, superseded for coding execution by §11.17): signature update/alert operations, durable **€5 pre-paid OCR/AI** cost reservations, clean-host/boot/load/exhaustion and other §11.15 gates. The owner subsequently chose direct Hermes implementation in the current development environment, so repairing the OpenCode sandbox is no longer a prerequisite. Live messaging-only/developer restrictions and sensitive-intake-disabled settings remain untouched. P2.6/P6.4/P6.8 remain unchecked.

## 11.17 Local signature-age monitor — direct Hermes implementation

Owner explicitly stopped OpenCode attempts and selected current-environment synthetic tests; no new coding sandbox or approval bypass was used. Prior sandbox-repair requirement in §11.16 is superseded for this slice, not for future native deployment acceptance.

- [x] Read-only Python standard-library `deploy/native-scanner/signature_monitor.py` reports fresh/warning/expired/invalid JSON with exits 0/1/2/3. Warning starts at two days; expiry is strictly greater than seven days, matching the unchanged AV wrapper. Any future timestamp is invalid. Explicit active CVD/CLD path, no silent fallback, one bounded 512-byte read, regular-file/no-follow/nonblocking checks and malformed/truncated metadata rejection.
- [x] Behavioral RED before implementation (fresh CLI expected 0, actual 2 due to missing command); malformed metadata and cut-epoch regression REDs before fixes. Final **16 Python tests passed** using scratch temporary synthetic files. Typecheck/lint/build exited 0; **24 unit files / 184 tests passed**. Known unrelated retired transport `pool.query` fixture stderr persists. Commands, exact scope and sanitized evidence: `docs/SIGNATURE_AGE_MONITOR.md`.
- [ ] Controlled updater/cryptographic verification/immutable promotion/coordinated deployment and scheduled external alerts remain open. This is a local monitor only, not live alert delivery or fresh native matrix acceptance. Durable **€5 pre-paid OCR/AI financial reservation/reconciliation** gate remains open.

No wrapper/parser security changes, installed signature writes, host services, live DB tests, paid calls, Google writes, attachment enablement, memory-floor reduction, commit or push. Live restrictions and P2.6/P6.4/P6.8 remain unchanged.

## 11.18 Controlled offline signature verification / snapshot selection — direct Hermes

This supersedes only the offline verification/promotion coding deferral in §11.17. **No live updater, download, engine reload or deployment was activated.**

- [x] Standard-library `deploy/native-scanner/signature_update.py`: separate offline prepare/promote, required daily/main/bytecode signed CVD policy with matching detached signatures, installed sigtool detached authentication **plus** archive integrity, existing daily-age monitor, re-verification at promotion. CLD/unsigned/custom fallback is intentionally unsupported.
- [x] Bounded private candidate copy; immutable versioned six-file snapshots, same-filesystem fsync/atomic pointer commit, exclusive cross-process update lock, path/ownership/permissions/no-follow/nonblocking safety, preserved previous snapshots, caught failure rollback and explicit older-version rollback requiring still-valid signatures/age. Indeterminate persistent-I/O failures are explicit, not false claims of unchanged pointer. Process crashes expose an old or complete new snapshot, never per-file partial promotion.
- [x] Behavioral missing-command, fsync-rollback, downgrade and cross-filesystem REDs before their implementation/fixes. Focused synthetic filesystem/concurrency/SIGKILL/failure regressions plus the unchanged 16 monitor tests: **31 Python tests passed**; synthetic verification stubs are **not** cryptographic evidence.
- [x] Real installed sigtool 1.5.4 in a no-network/no-secret bounded disposable container verified **all three existing public signed CVDs**, rejected tampered bytecode payload and missing certificates, exit 0. Large databases were read in place; only the 281,702-byte bytecode DB was copied for the negative control. Container cleanup read back. No fabricated native success or real installed DB writes.
- [x] Fresh typecheck/lint/build exit 0; **24 unit files / 184 tests passed** (known unrelated retired transport fixture stderr persists). No pilot DB/integration/e2e or full daemon/actual-worker matrix rerun. Native memory floor unchanged. Existing dirty changes preserved, no commit/push.

Artifacts: `deploy/native-scanner/{signature_update.py,test_signature_update.py,verify-signatures-local.py}` and [CONTROLLED_SIGNATURE_UPDATES.md](docs/CONTROLLED_SIGNATURE_UPDATES.md). Runbook provides the exact concrete `SCANNER_SIGNATURE_DIR` manual handoff consumed by existing daemon/validator packaging, coordinated acceptance/rollback and crash-durability caveats. `current` is on-disk selection only; **not** a live-reload or known-good loaded-engine claim.

Still open: approved fetching/updater environment, deployment/artifact review, coordinated production daemon/client recreation and acceptance, scheduling/external alerts, power-loss/load/retention recovery and other release gates; durable **€5 pre-paid OCR/AI financial reservations/reconciliation** and billing linkage. Live messaging-only/developer restrictions and sensitive-intake-disabled settings remain untouched. **P2.6/P6.4/P6.8 remain unchecked.** No OpenCode, approval bypass, network signature update, host services/timers, paid calls or Google writes.

## 11.19 Scheduled local signature operations — direct Hermes, templates uninstalled

- [x] Actual `signature_ops.py` oneshot with atomic restricted status, sanitized journal JSON, state transitions/recovery, nonblocking lock and 15-minute stale-status aggregation. Fresh/warning/expired/invalid exits 0/1/2/3; absent accepted deployment is **NOT_CONFIGURED**, never healthy host-header fallback.
- [x] Explicit equal immutable daemon/client snapshot attestation, distinct from updater `current`. No authoritative active snapshot exists in the messaging-only pilot. Health leaves scanner disabled/notconfigured outside messaging checks until an attestation is deliberately supplied; configured stale/warning/expired/invalid degrades health.
- [x] Uninstalled monitor service/timer and separate manual offline validated candidate-prepare service, no fetch/promotion/reload/restart automation. Exact approval-only activation and coordinated deployment handoff in [SCHEDULED_SIGNATURE_OPERATIONS.md](docs/SCHEDULED_SIGNATURE_OPERATIONS.md).
- [x] Observed behavioral REDs for absent CLI, writable header and health integration. Real subprocess synthetic lifecycle/recovery, stale status, independent lock and unsafe permissions exercised. **34 Python tests passed**; systemd nonactivating verify accepted 3 units (unrelated xfs warnings); typecheck/lint/scratch build and **24 files / 184 unit tests passed**; diff whitespace check clean.
- [ ] Actual schedule activation, accepted deployment/attestation and external delivered alerts remain unapproved/unconfigured. Operator attestation is not automatic loaded-engine proof; out-of-band deployment changes require invalidation. No fresh cryptographic/native-worker acceptance claimed here.

No OpenCode, bypass, installed/enabled units, network download, host signature writes, pilot restart, attachments, paid calls, Google writes, DB truncation, memory-floor reduction, commit or push. Prior dirty edits preserved. **Next smallest build slice: durable €5 pre-paid OCR/AI financial reservation/reconciliation**, with billing linkage and live rollout still separately gated. P2.6/P6.4/P6.8 remain unchecked.

## 11.20 Production service-account authentication readiness — synthetic, not activated

This corrects the temporary-token direction: `TOKEN_FILE_VERIFICATION.md` is an isolated verification tool, **not production auth**. Existing production `loadServiceAccountProvider` / runtime selection is retained; no new auth framework or temporary-token production startup was introduced.

- [x] TDD-observed REDs then GREEN: service-account concurrent refresh singleflight, trusted exact Google OAuth endpoint and no redirects, sanitized signing/exchange failures, strict expiry with 60-second advance refresh, malformed-key-loader sanitization. Five new synthetic RSA/injected-transport tests; no live token exchange. Existing REST auth integration fixture now injects local transport rather than configuring an untrusted token endpoint.
- [x] Fresh `python3 deploy/native-scanner/verify-checks.py` exit 0: typecheck/lint/build; **213 unit / 138 integration / 2 e2e** passed using established `sudo -n docker` disposable PostgreSQL 17 harness. Existing unrelated retired transport fixture `TypeError: pool.query is not a function` remains visible in stderr. Financial regression coverage reran: per-attempt durable reservations, denied 401/no automatic auth replay, retries require new holds, no response-based release. Temporary-token post-admission hook remains isolated; production loader is still selected by `buildRuntimeProviders`.
- [x] Opt-in `deploy/compose.google-auth.yaml`: exact read-only runtime key mount, no automatic absent-host path creation, dedicated supplemental credential group 20001, project `clever-rite-515818-b7`, processor `6b43766029d02cb3`, region `europe-west2`. Secret-free Compose merge assertions passed for all three runtime services and preserved base staging/encryption mounts. Root `.dockerignore` now allowlists build inputs; no keys are to be placed in repo/build context.
- [x] `docs/PRODUCTION_GOOGLE_AUTH.md` gives the practical keyed VPS path while WIF issuer is unavailable: explicit user-only key creation, independently verified SSH host key, direct Cloud Shell→VPS encrypted transfer, restrictive ownership/modes, no JSON logging, permission separation/Workspace caveat, rotation/revocation and mandatory container recreation (loader caches key and file bind mounts retain inodes).
- [ ] Live readiness remains blocked on explicit key creation/transfer approval, current IAM/billing/credential acceptance, Workspace destination permissions, trusted live prices/model/financial authorization provisioning, approved artifact/scanner deployment and recreation/auth-only acceptance. No permanent key generated, Google/student write, paid call, credential change, service restart, migration, commit/push or OpenCode run. Preserve existing live messaging/developer/intake restrictions. This is tested code/config/runbook readiness, **not deployed production success**; P2.6/P6.4/P6.8 remain unchecked.

## 11.21 Real Google DEMO saves and actual OCR — scoped acceptance, not full release

- [x] Created separate, clearly labelled **Own/Mukter DEMO** Drive roots and spreadsheets through the existing authorized Workspace identity; never read or modified actual student/source destinations or changed sharing. Exact URLs and readback evidence: [GOOGLE_DEMO_WORKFLOW.md](docs/GOOGLE_DEMO_WORKFLOW.md).
- [x] Executed normal onboarding and **real student confirmation → administrator case/token approval → durable jobs → production dispatcher/processor/sync → real Google Drive/Sheets REST** for both owners, using explicit synthetic seeded review inputs (not invented OCR/AI responses). Four SUCCEEDED sync receipts; two PDFs per owner, **one row 2 per separate owner sheet**, second document updates that same row. Independent live GETs checked row counts/UUIDs/owners/hierarchy and downloaded all four binaries; every byte matches the fixed 653-byte synthetic fixture. No real WhatsApp sends.
- [x] Independently executed the existing guarded synthetic OCR runner: **HTTP 200, OCR_SUCCEEDED, one page, one paid transmission**, 2026-11-27 07:06:24 UTC, exact supplied project/region/processor. Official current EUR SKU evidence supplied the conservative one-request quote; existing EUR1 authorization was not increased. Reused prior isolated verification data/socket paths after correcting the failed PostgreSQL initialization. Durable readback: **100 held cents**, actual invoice cost unknown; no release/retry/new approval. Details in the linked evidence, not a EUR1 cost claim.
- [x] Fresh existing isolated PostgreSQL17 harness exited 0: typecheck/lint/build; **214 unit / 160 integration / 2 E2E tests passed**. Existing unrelated passing retired transport `pool.query` stderr remains. No production logic was changed in this slice; added concrete acceptance runner/evidence instead of another framework. Dirty tree preserved; no commit/push.
- [ ] **P5.6 is NOT complete:** the application's review/extraction boundary was explicitly seeded; live OCR was proven separately, not wired through live Vertex extraction and real signed WhatsApp intake in this execution. DEMO names retain `OCR NOT LIVE` to prevent confusing seeded saved data with live extracted data. Next genuine gate is that connected document-to-extraction journey and controlled deployed acceptance, not more budgeting implementation. No public intake/attachments, pilot restart, existing-record migration, or unlimited paid permission.

## 11.22 Connected extraction/validation/correction stage — synthetic Vertex, live Google

- [x] Replaced seeded-review acceptance with a separate connected runner: normal inbound admission, explicit synthetic scanned staging/OCR, **production Vertex REST adapter with an all-missing synthetic HTTP response**, real extraction/schema/semantic validation, service-created encrypted candidates/reviews, student corrections, exact-revision confirmation, administrator owner approval, durable production sync and real DEMO Google save. No extracted values or confirmation snapshots are inserted by the runner. Detailed boundary labels: [GOOGLE_CONNECTED_DEMO.md](docs/GOOGLE_CONNECTED_DEMO.md).
- [x] Both owners independently read back at row 2 of new `CONNECTED SYNTHETIC AI V2` tabs in their existing DEMO spreadsheets; second HSC document updates the same row, preserves passport URL, leaves missing grades blank. Four SUCCEEDED sync receipts; folder hierarchy and all four downloaded 653-byte binaries verified. Exact IDs: `docs/GOOGLE_CONNECTED_DEMO_EVIDENCE.json`, `docs/GOOGLE_CONNECTED_DEMO_READBACK.json`. Earlier DEMO artifacts preserved; no source Sheets or real student data touched.
- [x] TDD RED→GREEN fixed invalid/missing passport confirmation consuming its review before identity validation. Missing/invalid nationality leaves review OPEN and permits actual student correction; stale edit tokens stay rejected; owner/sync rows remain absent until valid confirmation. Missing AI failure now releases only derivative disk quota, never paid financial holds; no candidates/extractions are fabricated.
- [x] Fresh unchanged isolated PG17 full harness exited 0: typecheck/lint/build; **214 unit / 162 integration / 2 E2E** tests. Known pre-existing passing retired transport `pool.query` stderr remains. Task-owned disposable application DB checkpointed and container removal verified; no pilot restart or DB access, paid-provider call, live WhatsApp send, attachment enablement, commit or push.
- [ ] **Recorded real OCR replay and P5.6 remain unaccepted.** Prior runner/log/private scratch contain HTTP200/page/text-hash receipt, not a captured OCR body; runner discards the `OcrResult`. No captured Vertex response was found. A hash is not replay input. Current synthetic OCR/Vertex fixture is NOT real extraction or actual replay; no replacement regex or invented OCR text was used. Semantic-warning durable review history is also unaccepted. Existing real EUR1 allowance remains 100 cents HELD; no retry/reset/new authorization. Next gates: recover genuine captured body or obtain separately scoped paid authority after evidence-based reconciliation; approve exact available Gemini Flash model/region and current EUR whole-request pricing/bounds, then capture and verify real extraction. See linked blocker details.

## 11.23 Developer-only OpenWA attachment → durable worker → isolated image validation

Historical verification-bootstrap checkpoint; ordinary selector and current remaining gates are superseded by §11.24 below.

- [x] Reused `deploy/native-scanner/verify-worker.py` and its existing disposable PG17/socket/staging topology; added explicit `--openwa-developer` plus verification-only `openwa-developer-worker.mjs`. Ordinary runtime image, production durable pg-boss dispatcher/processor, explicit developer media provider and encrypted storage. This is a real independently running durable worker with a **verification bootstrap**, not activation of `dist/worker.js` or its live provider factory. All OCR/AI/Drive/Sheets ports disabled; sends throw. No runtime/config defaults changed.
- [x] Observed wiring RED: ordinary Easy API provider admitted signed native media but made **0 rather than 2** lookup/decrypt calls; explicit developer provider GREEN. Rebuilt current ordinary runtime image through existing secret-free/no-network build after exposing stale cached normalization. Fresh `python3 deploy/native-scanner/verify-worker.py --images-only --openwa-developer --evidence /home/ubuntu/.hermes/cache/scratch/po-openwa-image-final.json`, exit 0: **10** durable-worker cases. Two PNG/JPEG encrypted binary roundtrips, five actual isolated decoder/bounds denials, pre-provider quota denial, killed-parser RETRY and signed STOP after admission/before worker denying all HTTP/no object. Invalid HMAC/nonallowlisted sender denial and inbound/completed-job replay verified; completed jobs retain attempt_count=1 and no repeat decrypt/object. Consent-denied jobs currently complete an authorization no-op while document stays RECEIVED/PENDING, not successful staging. Zero extraction/sync/permanent records. Disposable cleanup and exact pilot IDs/start times unchanged.
- [ ] **Fresh full native AV/PDF/signature matrix is blocked, not passed.** `python3 deploy/native-scanner/verify-worker.py --openwa-developer --evidence /home/ubuntu/.hermes/cache/scratch/po-openwa-full-native.json` exits 1 at unchanged **1550000 KiB** admission floor: **855752 KiB** available. Host has **3906216 KiB** RAM, no swap; existing OpenWA/browser/search/application/retained verification DB processes remain running. No live service or other task's retained DB was stopped. The successful image-only topology deliberately retains the existing **`/bin/true` AV fixture** and real isolated Pillow/bounded decoder; it is **not ClamAV acceptance**. Full provider/native branch is wired but remains unexecuted.
- [x] Fresh unchanged `python3 deploy/native-scanner/verify-checks.py`, exit 0: typecheck/lint/build; **224 unit / 170 integration / 2 e2e** passed. Known unrelated passing retired transport `TypeError: pool.query is not a function` persists. Exact scope, commands, actual readbacks and log paths: [OPENWA_DEVELOPER_MEDIA.md](docs/OPENWA_DEVELOPER_MEDIA.md), [OPENWA_DEVELOPER_WORKER_EVIDENCE.json](docs/OPENWA_DEVELOPER_WORKER_EVIDENCE.json).

Remaining actual gates: resource-admitted full native developer-provider execution; reviewed ordinary/deployed worker developer selection and current gateway dependency/capacity; actual real WhatsApp attachment and separately authorized connected extraction/save. Prior genuine Google journey remains separate. No paid calls, ledger/pricing changes (156 cents remain HELD; no allowance), Google writes, WhatsApp sends, secrets, pilot DB/config/restarts, attachment activation, OpenCode, commits or pushes. Massive prior dirty tree preserved. **P2.6/P5.6/P6.4/P6.8 remain open.**

## 11.24 Ordinary runtime developer-staging selector — implemented, inactive (2026-11-27)

- [x] TDD factory RED (fell through to Google-credential requirement), minimal opt-in GREEN; unsafe configuration/recovered-job RED (18 failures), final 20 focused selector tests pass. Added `OPENWA_MEDIA_MODE=disabled|developer-staging`, default disabled. Selection requires live OpenWA, exact HTTP 127.0.0.1 origin, explicit developer phone allowlist, API key/session/webhook secret, isolated native socket and sensitive-intake flag; rejects messaging-only combinations. Existing messaging-only behavior and full-live financial requirements are unchanged.
- [x] Ordinary `buildRuntimeProviders` selects the adapter without constructing OCR/AI/Google/financial clients; disabled ports remain fail-closed. `src/worker.ts` wires staging-only processor policy: recovered extract/sync/reconcile/unknown jobs reject nonretryably before DB/provider reads. Existing privacy/consent/decrypted-recipient authorization and quota/native validation remain required. Ordinary-worker behavioral RED: synthetic COLLECTING PNG enqueued one extract job; GREEN suppresses extraction regardless of owner-gate state. No full-processing claim.
- [x] Existing `verify-worker.py --images-only --openwa-developer` now runs **`node dist/worker.js`**, not the old verification bootstrap. Rebuilt ordinary image with `python3 deploy/native-scanner/build-worker-local.py`; fresh 10-case signed synthetic v5 matrix passed, including encrypted PNG/JPEG roundtrip, five decoder denials, quota, outage, withdrawal, duplicate admission/completed-job replay and COLLECTING no-extraction control. Actual worker/factory selection gate is closed offline. **AV remains `/bin/true`; no ClamAV/PDF acceptance.** Cleanup and exact pilot IDs/start times unchanged.
- [x] Fresh unchanged `python3 deploy/native-scanner/verify-checks.py`, exit 0: typecheck/lint/build; **244 unit / 170 integration / 2 e2e** pass. Existing passing retired transport `pool.query is not a function` stderr persists. `git diff --check` passed. Logs `/home/ubuntu/.hermes/cache/scratch/po-openwa-selector-{red,green,guards-red,worker-red,build,worker,full}.log`; exact readback [OPENWA_DEVELOPER_RUNTIME_EVIDENCE.json](docs/OPENWA_DEVELOPER_RUNTIME_EVIDENCE.json), operator contract [OPENWA_DEVELOPER_MEDIA.md](docs/OPENWA_DEVELOPER_MEDIA.md). Prior bootstrap evidence remains historical, not relabelled.
- [ ] Full-native memory gate remains blocked: one bounded admission **before implementation** refused **908484 KiB < unchanged 1550000 KiB floor**, no test resources created. Native evidence `po-openwa-selector-native-blocked.json`. Read-only process/container usage identified real occupation (OpenWA ~591.8 MiB, browser ~175.2 MiB, search ~113.5 MiB, host Hermes/Node ~523/511 thousand KiB RSS); retained DBs ~27.61/24.38 MiB are not cleanup targets. **Concrete safe owner remedy:** separate preferably 8 GiB verification host, cached toolchain/public signature DBs/certs and >=1550000 KiB MemAvailable; selected secret-free source only. This avoids stopping retained DBs/pilot/other services. No swap/floor reduction/cache-dropping workaround, no provisioning or repeated readiness-build loop.
- [ ] Remaining deployment/real acceptance: independent review and explicit activation approval; gateway decrypt-allocation/dependency/capacity acceptance; memory-admitted full native AV/PDF/signature actual-worker matrix; real signed WhatsApp lookup/decrypt; separately approved connected extraction/save. Current selector stages only, does not restore full-processing jobs. No live config/restart, sensitive-intake activation, sends, secret access, paid calls, Google writes, ledger/pricing work, OpenCode, commit/push. Prior held156/remaining0 unchanged, not reread. **P2.6/P5.6/P6.4/P6.8 remain open.**

## 11.25 Hardened gateway offline checkpoint — route/lifetime gates CLOSED, activation BLOCKED

- [x] Superseded first candidate `sha256:04aeea8d1dd6d7f15e0f12cd384cb65fb62afb46f4785113a9cb814a707ed4ee` with offline rebuilt `paperoffice-openwa:5.14.1-hardened-offline`, ID/local RepoDigest `sha256:e137b73a85c622562aa84eb2b525626dfc4a415a55acaf13e5f309f222aade52`. Build used `--network none` and cached unchanged dependency/audit layers; no registry/audit refresh or live gateway activation. Exact built npm audit readback: **0 vulnerabilities**, not OS/Chromium acceptance.
- [x] Actual adapter route RED then correction to GET `/api/messages/get`, POST `/api/media/decrypt`. Decisive built-image regression now loads the **real application adapter**, installed ApiServer, installed native Client lookup/decrypt methods and installed Message validation, through genuine synthetic TLS sockets and upstream authenticated CBC/MAC. Complete native Message roundtrip returns exact plaintext; incomplete `{id}` fails400. Lower-level application/worker fixtures use corrected paths and complete required Message fields; they are not the decisive schema evidence.
- [x] Original actual paused-JSON test RED200→GREEN429. Exact-original-hash/version-guarded API build patch holds one process-wide `/api` admission through Node response finish/close, no retained work queue, fixed10s total lifetime. AsyncLocalStorage propagates disconnect/deadline abort and remaining budget into actual patched decrypt (both module formats); crypto/byte/host policies unchanged. Actual API→Client→decrypt→TLS tests prove busy429 during stalled upstream and paused15MiB plaintext DataURL JSON; disconnect closes downloader and allows recovery; deadline closes downloader; paused response deadline releases admission **before client closes** and recovery succeeds. Broad `/api` gate also serializes other API commands; no cancellation of non-decrypt side effects is claimed.
- [x] Fresh bounded network-none image checks: **7/7** decrypt/dependency/TLS/API/lifetime/patch guards pass, installed API/config/QR + real webhook→HMAC smoke passes; **8 additional pass/1 optional installed-asset skip**. Patch drift/double-apply fails without mutation. Fresh unchanged `python3 deploy/native-scanner/verify-checks.py` exit0: typecheck/lint/build, **244 unit /170 integration /2e2e** pass; unrelated passing retired transport `pool.query` stderr persists. `git diff --check` passes. Exact commands/logs/bounds: [OPENWA_HARDENED_OFFLINE_GATE.md](docs/OPENWA_HARDENED_OFFLINE_GATE.md).
- [ ] Parent independent review, actual CDN compatibility and memory-admitted full native AV/PDF/signature actual-worker acceptance remain open. Synthetic TLS is not real CDN host inventory/URL/redirect compatibility; keep exact hostname allowlist, seek separately approved harmless developer attachment rather than probing live metadata. Broader session-sync/browser acceptance is unproven. Existing ordinary worker image must be rebuilt with corrected adapter before an approved deployment; no worker image/deployment updated in this gateway slice.
- [ ] Only after review/native prerequisites: request exact developer-staging-only gateway/worker/scanner activation plus one harmless synthetic developer attachment; preserve allowlist/consent/native checks, OCR/AI/Google disabled, no financial authority. Rollback scope in runbook. No live configuration/secret/session reads, restarts, sends/intake/deployments, paid/Google/ledger/pricing work, OpenCode, commit/push. Prior dirty changes preserved. P2.6/P5.6/P6.4/P6.8 remain open.

## 11.26 Independent final developer-staging review — conditional approval request, not deployment

- [x] Independently reviewed exact pinned listener/downloader patches and ordinary staging-only worker boundaries; Docker verified gateway `sha256:1cea04067529d328df5b1e6643fff17b793b15d6e9044ae8c8c9aa57308c032b` and common runtime worker `sha256:6ca19ee0ad8a4e4f1511af591e343a89262737a72b93551e039f73c75ce06a0a`. Installed helper hashes match source. Fresh independent exact-image network-none/nonroot gateway matrix **11pass/0fail**, exit0. Independently parsed corrected-worker full native evidence: **20 unique cases**, all forbidden effects zero, cleanup/pilot identity evidence true; native matrix was not rerun in this review.
- [x] Read-only candidate OS inventory and existing gateway containment inspection: root default, Chromium156.0.8078.108 with --no-sandbox, host network, writable rootfs/default capabilities/no explicit security options. Existing 2GiB/256PID bounds are not browser isolation. No fresh OS/Chromium advisory database assessment; cached zero npm advisories do not clear OS CVEs. Whole-listener serialization/429/10s, health/QR availability and non-cancellable send ambiguity require explicit temporary owner acceptance, not a broad secure-image claim.
- [ ] Ready to request **conditional bounded developer maintenance/test approval**, not execute deployment. Necessary execution hold points: reviewed exact manual-pilot launch/queued-work handling, backup/rollback identities, one cryptographically verified still-fresh immutable identical daemon/client signature snapshot with readiness, memory/disk admission and observed combined-service pressure, exact single developer allowlist and real consent. Actual WA/CDN remains the intended one-fixture acceptance, not another offline build loop. Full risk disposition, exact approval question and rollback: [OPENWA_FINAL_DEVELOPER_REVIEW.md](docs/OPENWA_FINAL_DEVELOPER_REVIEW.md).

Only documentation changed. No live config/secrets/sessions, deployment/restart, paid/Google/ledger/pricing effects, live WA endpoint, OpenCode or commit. P2.6/P5.6/P6.4/P6.8 remain open.

## 11.27 Passport-first residence-aware onboarding v2 — offline implementation

- [x] Direct Hermes implementation (no OpenCode): welcome/privacy + consent → passport extraction/review/confirmation FIRST → silent Own/Mukter admin gate → explicitly confirmed current residence → explicitly confirmed Bachelor/Master → passport sync/create row → Italy-only confirmed visa → independently confirmed email/mobile/address and multiple/undecided program/university/city → parents applicability → personalized checklist and queued collection. Confirmed-nationality BGD language rule unchanged; no reference question.
- [x] Additive `0010_onboarding_residence.sql`, not applied live. Existing applications/checklist contracts default v1; new acknowledged cases use v2. Four-part Owner/Country/Degree/Student REST folder hierarchy, preserved old three-part keys and authorized folder receipts even after country/degree revision. Exact review codes, replay/privacy-ACK protections, passport uniqueness, staff-only owner assignment, silent gate, same-row/archival safeguards retained. Approved recovery works across extraction/review/dispatch and requires missing route confirmations before sync.
- [x] Residence-based checklist for both degrees/all branches; common 12th/10th Grade apostilles, Master syllabus not bachelor apostille; father/mother NIDs and CV optional as specified, Bangladesh no extras, Italy asylum no applicant visa. BOTH/one/NEITHER permits captured; neither remains staff-blocked. Work sponsor requirements require a protected applicant-specific staff definition and audit reason, never an AI list. Staff notified of unresolved sets. Exact single/multipart and sentinel completeness regressions prevent wrong-parent/generic-upload completion. STATUS exposes applicable parts. No dashboard.
- [x] Actual RED→GREEN slices and updated historical tests. Full unchanged `python3 deploy/native-scanner/verify-checks.py`, exit 0: typecheck/lint/scratch build; **260 unit / 191 integration / 2 e2e passed**. Full log `/home/ubuntu/.hermes/cache/scratch/po-onboarding-full-final.log`; per-slice RED/GREEN logs and detailed boundary [ONBOARDING_RESIDENCE_V2.md](docs/ONBOARDING_RESIDENCE_V2.md). Main regression uses actual inbound handler, durable production worker/extraction/review/edit/confirmation/admin/route/same-row sync and queued secondary document; separate actual loopback REST hierarchy and all-branch checklist tests. Existing unrelated passing retired transport `pool.query is not a function` stderr remains visible.
- [x] PRD/ARCHITECTURE/DATABASE updated. New Own/Mukter candidate mappings documented privately, not installed in public/runtime config; both Information gid0 / File check gid607255483. User/parent reports six rows read-only verified, not a new live call here.
- [ ] Separately authorized deployment/migration and exact live Information/File check column mapping/permissions/adoption/readback are NOT performed. Generic writer was not connected blindly. Actual applicant-specific sponsor sets and neither-parent reviews require real staff decisions; no automatic waiver. Existing P2.6/P5.6/P6.4/P6.8 and legacy/native/provider release gates stay open.

No external/Google writes, paid/live calls, WhatsApp sends, pilot DB, live config, restart, deployment, commit or push. Initial task Git status was clean; all new changes remain unstaged. Verification is isolated offline implementation evidence, not production acceptance.

## 12. Definition of done for each task and release

A task is done only if implementation and applicable tests were executed and results documented; configuration/examples contain no real secrets; user-approved business rules retained; failures are explicit and recoverable; documentation updated. A release is done only after all PRD acceptance criteria and blocking policy/privacy/security decisions are resolved, synthetic/live sandbox tests passed as authorized, production costs and credentials approved, and owner approves deployment. Keep production disabled until then.
