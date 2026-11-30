# Retired transport removal — 2026-11-30

OpenWA remains the default transport; Meta remains an explicitly selected alternative. The obsolete third transport is no longer accepted by configuration, registered by the API, constructed by the worker, or proxied by Caddy. Existing live configuration was not read or edited: an operator must separately remove obsolete environment entries and select a supported transport before any later authorized restart. Unknown provider selectors fail validation rather than falling back.

## Removal manifest

Deleted:
- The retired REST messaging/media adapter and webhook normalizer.
- Their dedicated unit and HTTP/PostgreSQL/worker integration suites.
- The obsolete local sandbox setup report.

Removed from shared code/configuration:
- Webhook imports, GET/POST registration, dashboard probes, shape/logging helpers and retired root-discovery branch in `src/app.ts`.
- Selector enum choice and six settings in `src/config.ts`; runtime construction in `src/runtime/providers.ts`.
- Reverse proxy handler in `Caddyfile` and example environment block.
- Retired cases/imports in routing, bounded downloads, production hardening, REST integration and unit/integration pilot allowlist suites. The noisy invalid-pool logging fixture was deleted, not silenced.
- The obsolete fixture-error detector in `deploy/native-scanner/verify-step-two.py`.

No dedicated npm dependency existed; package manifests and lockfile are unchanged. Shared outbox status reconciliation, pending/enqueued handling, stored-recipient authorization, encryption, byte/deadline controls, consent gates and all OpenWA/Meta implementations remain intact.

Current setup/architecture/approval/runbook instructions were corrected. Obsolete TASKS sandbox implementation/setup sections were deleted; retained historical evidence uses the generic label “retired transport” rather than pretending those past runs were OpenWA or warning-free. Existing counts, external log paths and historical observations were preserved. Old external logs and Git history were not rewritten. Machine-readable historical fixture labels are similarly archival, not current runtime capabilities.

## Verification

- Source-first RED: `python3 deploy/native-scanner/verify-checks.py --command 'npx vitest run tests/unit/retired-transport.test.ts tests/unit/webhook-routing.test.ts --cache=false'`: **2 failed / 13 passed**, expected failures were acceptance of the retired selector and six exposed settings. Log: `/home/ubuntu/.hermes/cache/scratch/po-transport-red.log`.
- GREEN/full unchanged command: `python3 deploy/native-scanner/verify-checks.py`, exit **0**, typecheck/lint/scratch build; **36 unit files / 255 tests**, **33 integration files / 187 tests**, **1 e2e file / 2 tests**, all pass. Final repeated log: `/home/ubuntu/.hermes/cache/scratch/po-transport-full-final.log` (earlier full pass: `po-transport-full.log`). Zero occurrences of `pool.query is not a function` in this log. The new four-case regression rejects the selector, removes settings, asserts default OpenWA and retired GET/POST absence under each supported selection. Existing signed OpenWA probes, REST/media, real disposable PostgreSQL/worker and onboarding suites also pass.
- Repository-wide case-insensitive byte/content and pathname scan excluding `.git`, `node_modules`, `dist`, `build`, `__pycache__`: zero obsolete provider-name references. Regression test constructs the retired identifier from character codes solely as a negative acceptance input, not a supported configuration.
- `git diff --check` passed. Full harness script unchanged. All preexisting onboarding changes retained: 31 initially dirty files byte-identical; only architecture/PRD/TASKS, prior onboarding evidence prose and the mixed REST test also needed retirement edits. Baseline and audit: `/home/ubuntu/.hermes/cache/scratch/po-retirement-baseline/`, `po-transport-audit.json`.

## Boundaries and open gates

Only synthetic/offline disposable checks ran; no live credentials/configuration edits, Google/paid calls, account linking/sends, pilot DB writes, service restart, deployment, commit or push. Native scanner/container/browser acceptance was not rerun. P5.1/P5.6 and live attachment acceptance remain open; slow-extraction execution ownership, browser sandbox, supplied workbook mapping/legacy adoption and backup/restore/cutover retain their existing gates. Removing the retired implementation is not production acceptance.
