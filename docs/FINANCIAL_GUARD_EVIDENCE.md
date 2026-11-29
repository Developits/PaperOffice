# Financial guard — isolated synthetic verification evidence

## Result and boundaries

Verified 2026-11-27 using the repository's existing `deploy/native-scanner/verify-checks.py` harness through its approved `sudo -n docker` route. Final combined command exited **0**. No pilot database, credential mount, paid OCR/AI call, Google write, API/billing change, application restart, sensitive document, attachment enablement or timer activation was used. No OpenCode invocation, dependency installation, commit or push occurred. Extensive pre-existing changes were preserved.

These are synthetic transport, database and workflow checks, **not real Google acceptance or live billing verification**. Pricing amounts in test helpers are fabricated synthetic fixtures and cannot be used for paid activation.

## Actual command

Run from `/home/ubuntu/projects/PaperOffice`:

```sh
python3 deploy/native-scanner/verify-checks.py
```

The final invocation redirected output to a scratch log, preserved the command exit code and returned `verification_exit=0`. Scratch log: `/home/ubuntu/.hermes/cache/scratch/paperoffice-financial-verification.log` (ephemeral, not committed).

The harness ran, in sequence:

```sh
npm run typecheck
npm run lint
npm run build -- --outDir /scratch/dist
npm test -- --cache=false
npm run test:integration -- --configLoader native --cache=false
npm run test:e2e -- --configLoader native --cache=false
```

| Check | Actual final result |
| --- | --- |
| Typecheck | Exit 0 |
| ESLint | Exit 0 |
| Build | Exit 0; output inside disposable `/scratch/dist` |
| Unit | 25 files, 185 tests passed |
| Integration | 25 files, 120 tests passed |
| Financial integration file | 32 tests passed, included above |
| E2E | 1 file, 2 tests passed |
| `git diff --check` | Exit 0 |
| Disposable harness container cleanup | `sudo -n docker ps -a --filter 'name=po-scanner-checks-' --format '{{.Names}}'` returned no names after verification |

The unit suite still emits the existing `TypeError: pool.query is not a function` stderr in `live-pilot-allowlist.test.ts`'s arbitrary delivery-status test; it passes, as it did during the initial default-denial RED run. This is not a warning-free test-output claim and was not silently fixed as part of financial scope.

## Isolation

Existing harness, unchanged: disposable `postgres:17-alpine` with no external network, tmpfs data/runtime directories, synthetic-only credentials/database. Financial tests query `SHOW server_version_num` and assert major 17. A separate `node:26.13.1-bookworm-slim` client joins only that container network namespace, with repository/toolchain mounts read-only, an empty allowlisted environment and scratch-only write mounts. Existing CPU/memory/PID/file-size/no-new-privileges/capability limits apply. There are no host DB ports, pilot volumes or ambient Google credentials in the client. Harness removes both containers afterward.

## Test-first and regression evidence

Focused runs used:

```sh
python3 deploy/native-scanner/verify-checks.py --command \
  'npm run test:integration -- --configLoader native --cache=false tests/integration/financial-guard.test.ts'
python3 deploy/native-scanner/verify-checks.py --command \
  'npm test -- --cache=false tests/unit/paid-paths.test.ts'
```

Observed RED evidence included missing financial migration tables; default adapter denial failing with `OCR_RESPONSE_MISSING_DOCUMENT` because transport was reachable; quote expiry after a held admission lock incorrectly returning `AUTHORIZED`; page-bound violation allowing another reservation; and Vertex usage-bound violation returning `VERTEX_RESPONSE_EMPTY` instead of freezing. Implemented those controls and reran to GREEN. Intermediate fixture fixes included reading PostgreSQL bigint counters as integers for bounded test assertions, adding the financial migration/table count to both existing schema assertions, and keeping synthetic-fetch assertions outside the HTTP retry catch so failures cannot masquerade as transport errors.

Covered behavior:

- Atomic spent-plus-held ceiling; independent concurrent processes, later process restart and separate SERIALIZABLE transactions; one admitted 300-cent request when contenders cannot all fit.
- Stable UUID one-shot reservation replay denial, idempotent exact reconciliation and conflicting reconciliation rejection.
- Confirmed EUR cost above reservation recorded in full, global freeze, retained debt, no future authorization.
- Per-transport OCR/Vertex retries; 429/5xx, synthetic lost response/network throw, malformed JSON, and 200/400/401/403 do not release holds. Tests inspect committed held amounts and quote snapshots before transport returns.
- Missing/expired/mismatched/currency-invalid quotes, request/page bounds and unsupported token-bound attestation deny before transport. Database unavailability denies before fetch.
- UTC month boundary independently of session timezone; old unresolved periods block new authorization until explicit confirmed-no-charge evidence. Expired quote is checked after lock waiting.
- Native-scanner preflight is required by the paid OCR adapter; production wiring uses the configured scanner/maximum pages. Synthetic preflight is explicitly labeled, not real native/Google acceptance.
- Provider-reported page/token bound violations freeze subsequent calls while retaining unknown-charge holds.
- Reconciliation CLI exercised twice, row read back, fractional cent argument rejected.
- Existing retention sweep leaves an old ambiguous financial reservation intact while expiring/deleting sensitive staging.
- Existing full pipeline, consent withdrawal, owner gate, pilot allowlist and messaging-only tests still pass. Mock providers remain local; missing financial guard blocks real REST adapters even with synthetic transport injection.

## Exact file manifest for this slice

New:

- `migrations/0006_financial_guard.sql`
- `src/repositories/financial-guard.ts`
- `src/security/financial-guard.ts`
- `scripts/financial-reconcile.ts`
- `tests/helpers/financial.ts`
- `tests/helpers/financial-child.ts`
- `tests/integration/financial-guard.test.ts`
- `tests/unit/paid-paths.test.ts`
- `docs/FINANCIAL_GUARD.md`
- `docs/FINANCIAL_GUARD_EVIDENCE.md`

Modified, preserving existing edits where present:

- `.env.example`
- `TASKS.md`
- `src/adapters/document-ai-rest.ts`
- `src/adapters/vertex-ai-rest.ts`
- `src/adapters/http.ts`
- `src/config.ts`
- `src/runtime/providers.ts`
- `src/worker.ts`
- `src/scheduler.ts`
- `tests/integration/providers-rest.test.ts`
- `tests/integration/migrations.test.ts`
- `tests/integration/boss.test.ts`
- `tests/integration/phase6-retention.test.ts`

## Remaining gates / limitations

No reliable live EUR quote, billing currency/credit assessment, processor/model token contract, live Google acceptance, provider cost attribution or production deployment is established. The operator must supply reviewed conservative whole-request bounds, pin/review exact processor/model and expiry, approve the migration and financial evidence retention/backup continuity, resolve all debt/old holds and separately authorize any activation. The UTF-8-byte input-token bound and inclusion of every billed feature are **trusted operator attestations**, not automatically proven by the app. Leave paid operations default-denied if those claims cannot be supported.

€5 is only this application's authorization ceiling. It does not cap taxes, provider billing variance or broad multi-project/other-user Cloud spend. Lack of attributable final billing evidence means a hold stays, potentially indefinitely. No automatic release/unfreeze or billing reconciliation was added. See `FINANCIAL_GUARD.md` for the operational contract and recovery instructions.
