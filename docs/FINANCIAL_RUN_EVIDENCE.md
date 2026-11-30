# Cumulative 100-cent run guard — isolated synthetic evidence

Subsequent credential slice: `TOKEN_FILE_VERIFICATION.md` implements an explicit isolated
short-lived file provider/OCR factory. Production SA loading is unchanged. Owner supplied
processor `6b43766029d02cb3` in **europe-west2**, project `clever-rite-515818-b7`; older missing
processor/auth statements below describe the earlier evidence, not current setup instructions.
Credential transfer/auth verification and paid activation remain pending.

Date: 2026-11-27. Repository: `/home/ubuntu/projects/PaperOffice` (pre-existing dirty tree preserved).
No OpenCode, commit, push, live database migration/restart, attachment activation, Cloud
mutation, credential generation/deployment, paid request or Workspace write was performed.
The guard is **implemented, not live-active**. Supplied Cloud screenshot evidence is not
independent server access/billing verification.

## TDD evidence

All tests ran through the existing `deploy/native-scanner/verify-checks.py` harness,
using `sudo -n docker`, disposable PostgreSQL **17**, no external network, read-only
source/dependencies and an empty allowlisted synthetic environment. Database memory 256 MiB,
client 1536 MiB, 1 CPU, 96 processes; client writes only to its 128 MiB `/scratch` tmpfs;
240-second client wall timeout. Harness removes its uniquely named containers and asserts
no resources remain. No pilot database/volume/configuration/credentials were mounted.

Actual RED logs (outside repository, no secrets):

- `/home/ubuntu/.hermes/cache/scratch/po-run-red.log`: missing `financial_runs` relation;
  1 failed test, expected missing durable feature.
- `/home/ubuntu/.hermes/cache/scratch/po-run-red2.log`: shared OCR/Vertex run test expected
  `FINANCIAL_RUN_DENIED`, received `PROVIDER_ERROR` because the guard did not yet forward
  the authorization ID. Test retry option typo was corrected before final RED rerun.
- `/home/ubuntu/.hermes/cache/scratch/po-run-red3.log`: missing full-live run gate expected
  `FINANCIAL_RUN_REQUIRED`, received `FINANCIAL_DATABASE_REQUIRED`.
- `/home/ubuntu/.hermes/cache/scratch/po-run-red4.log`: independent child fixture ignored
  the run, allowing 1 monthly-only 300-cent child instead of 2 run-limited 50-cent children.

Tracer-bullet GREEN logs: `po-run-green1.log` and `po-run-green2.log` in the same scratch
folder, both exit 0. An intermediate full run correctly failed the two old schema inventory
assertions (33 vs 34 tables, missing migration version); those fixtures were updated, not
weakened. Additional tests verify existing safety behavior on the new attributed ledger.

## Final reproducible combined verification

Executed from the repository root:

```sh
python3 deploy/native-scanner/verify-checks.py
# Client command used by the existing harness:
# npm run typecheck && npm run lint && npm run build -- --outDir /scratch/dist &&
# npm test -- --cache=false &&
# npm run test:integration -- --configLoader native --cache=false &&
# npm run test:e2e -- --configLoader native --cache=false
git diff --check
```

Both actual exits: **0**. Full terminal output:
`/home/ubuntu/.hermes/cache/scratch/po-run-full-final.log`.

| Verification | Actual result |
| --- | --- |
| Typecheck | passed |
| ESLint | passed |
| TypeScript build to isolated `/scratch/dist` | passed |
| Unit | 26 files / **189 passed** |
| Integration, real isolated PostgreSQL 17 | 26 files / **128 passed** |
| E2E synthetic | 1 file / **2 passed** |
| New cumulative-run integration coverage | **8 passed** |
| New runtime/config unit coverage | **4 passed** |
| Existing monthly/transport financial suite | **32 passed**, retained |
| Whitespace diff check | passed |

Known pre-existing stderr in a passing unit fixture remains:
`tests/unit/live-pilot-allowlist.test.ts` emits `TypeError: pool.query is not a function`
from its synthetic retired transport status dependency. This was not introduced or fixed by the guard.
Passing tests are not a warning-free run or live acceptance claim.

## Coverage and trust boundary

- Six concurrent admissions reserve only 90 cents for 30-cent attempts; independent
  processes reserve 100 cents total, deny later process/restart, retain holds after exit.
- Actual `DocumentAiRest` then `VertexAiRest` transports, with injected synthetic fetch,
  observe committed run holds of 40 then 80 cents. Both HTTP 503 and lost-response cases
  deny the next retry before fetch. No assertions inside callbacks can masquerade as retries.
- Missing/unknown run denies without transport; malformed config is rejected literally.
  Full-live runtime requires a configured ID; mock/messaging-only existing suites pass.
- Unknown IDs are not auto-created; ceiling and authorization identity cannot be updated;
  replay is denied; monthly denial rolls back run admission. Distinct explicitly approved
  runs remain independent while still sharing the 500-cent monthly ceiling.
- Synthetic old-period attribution proves unresolved-hold rollover denial, then reconciled
  spending remains charged to the same run while the monthly period changes. This does not
  advance a production clock. Underquotation records all 280 cents of actual cumulative debt
  in the test, not a clipped 100, and freezes further global authorization.
- Exact repeated reconciliation remains idempotent; zero release requires explicit synthetic
  proven-no-charge evidence. No HTTP status or elapsed lease releases money.

Runtime SQL credentials/administrators are trusted, as in the existing monthly ledger.
They can deliberately destroy accounting or create another approval; operators must provision
exactly one row per actual owner authorization, not reset a session by issuing a new ID.
This is an application admission ceiling, not provider invoice/tax/FX or other-project spend
control. Trusted pricing, genuine Cloud authentication, exact processor/model, approved isolated
migration/provisioning and live activation remain **open gates**. The current credential loader
does not yet consume keyless ADC; see `SCOPED_CLOUD_NEXT_STEPS.md`.
