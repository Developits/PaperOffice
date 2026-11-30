# Genuine connected live acceptance — 2026-11-27

## Outcome

**Passed the approved connected synthetic passport → actual OCR → actual Vertex → student EDIT/CONFIRM → case-bound admin APPROVE → real DEMO folder/row → second HSC document → same-row update.** Runner exited 0; separate read-only external verifier exited 0 at `2026-11-27T09:14:25.887Z`. Exact metadata, usage, hashes, resource IDs and receipts: [GENUINE_CONNECTED_LIVE_READBACK.json](GENUINE_CONNECTED_LIVE_READBACK.json). Earlier no-execution/readiness/pricing-pending documents and execution blocker describe prior checkpoints, not current status.

Exactly **2 one-page OCR requests + 2 Vertex requests, zero paid retries**. All four returned HTTP 200. OCR used project `clever-rite-515818-b7`, London `europe-west2`, processor `6b43766029d02cb3`. Vertex used `gemini-3.1-flash-lite`, EU multi-region `eu`, `aiplatform.eu.rep.googleapis.com`. No countTokens, extra model call, real student data, source Sheet access, sharing change, public attachment intake, WhatsApp send, pilot migration/restart, OpenCode, commit or push.

## Actual artifacts independently read back

- [Own DEMO, GENUINE PROVIDER ACCEPTANCE V1, row 2](https://docs.google.com/spreadsheets/d/154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI/edit#gid=187870660&range=A2)
- [Student folder](https://drive.google.com/drive/folders/1NLZbjGLSaeDk2vOJvscQX8dVHPEfaga8)
- [Synthetic passport](https://drive.google.com/file/d/11n1uIlNzpMA_eCZlD1IODej59vlQc0sa/view), 855 bytes
- [Synthetic HSC certificate](https://drive.google.com/file/d/1qmJVJ9ADsrpGPHUwsA4zjFW-5oucDwzz/view), 810 bytes

Verified exactly one data row (row 2), unchanged student UUID, corrected full name, owner Own, current country ITA, passport URL retained after HSC save, HSC GPA 4.5/scale 5. Exactly two files; downloaded both binaries and matched exact generated PDF SHA-256. Student folder parent is ITA `1uVS0o3R0IG_KYoAzCT208nLehU6s3p5g`, whose parent is approved DEMO root `1q7C79rNxNR-I1hTHzzLFbkCgOkAirqzH`.

The production extraction created actual candidates before correction; hard assertions required OCR/AI-extracted passport number/nationality/name and HSC GPA/scale. No seeded extraction fields or mock provider results. Confirmation history retains one cancelled original passport revision and two confirmed reviews; both extraction warning envelopes remain present. Admin audit records OWNER_APPROVED/APPROVED and OWNER_DECISION/OK. Both documents are SAVED with one sheet_rows receipt.

## Raw captures and usage

Full raw bodies were persisted encrypted **before parsing** under private `/var/lib/paperoffice/genuine-acceptance/staging/evidence/bf882abd-5bb0-48d5-a447-7611b3ebf4fd/`. Evidence includes OCR layout and complete Vertex usage. Separate persistent evidence key `/var/lib/paperoffice/genuine-acceptance/evidence.key` is 0600 outside Git; staging/evidence directories 0700. The durable execution.claim remains; **do not rerun/remove it**. Retain private data/key through independent review and billing reconciliation. Raw bodies, credentials and tokens were not logged or added to Git.

- OCR pages: 1 + 1; extracted text lengths 196 + 165. Provider request ID headers absent (null); no invented OCR request IDs. Reservation UUIDs attribute attempts.
- Vertex response/request IDs: `okkJa4igNviNssgPsbrboAQ`, `r0kJa4voKPiNssgPsbrboAQ`.
- Vertex input tokens: 2,810 + 1,367 = **4,177**; candidate tokens 900 + 373 = **1,273**; reported total **5,450**. Both finish reasons STOP. `thoughtsTokenCount` was absent, not independently proven zero; raw response retained. MINIMAL thinking and combined 4,096-token output bound were configured.

## Approved ledger repair, backup and remaining liability

Owner explicitly approved smaller immutable run ceilings, verification monthly cap **156 cents**, retaining prior **100 cents held**, plus **only** the earlier approved 56-cent exact four-request run. No extra spend approval was inferred.

Observed RED: new 56-cent regression failed on fixed-100 constraint. Added forward migration `0009_financial_run_ceilings.sql` (1–100 integer cents); did not edit historical migration 0007. Regression reconstructs old constraint, creates old run/hold, applies forward migration, compares old rows unchanged, admits only four concurrent 14-cent reservations under new 56-cent run/monthly156, rejects invalid caps and immutable authorization edits. Production default monthly500 remains unchanged. Existing synthetic-OCR-only factory's exact100 check is deliberately specific to its historical approval; genuine factory reads the immutable operator-provisioned smaller ceiling and needs no hardcoded100 change.

Only preserved verification database `ocr_verification` on `paperoffice-ocr-verification-ledger-fixed` was changed. Root-private 0600 pre-migration pg_dump: `/var/lib/paperoffice/genuine-acceptance/ledger-before.dump` (11,143 bytes). Private durable before/after audit and approval: `ledger-migration-audit.json`, `approval.json` in same directory. No fresh ledger, no liability copy/reset, no hold release/reconciliation. This finance-only ledger had no schema_migrations table; forward SQL was applied transactionally with explicit private migration audit rather than applying domain migrations to it.

New immutable run: `bf882abd-5bb0-48d5-a447-7611b3ebf4fd`, limit56 / held56 / spent0. Its reservations are 1,27,1,27 cents. Prior run `6e6146ce-1d2b-4cf9-9567-202611270001` and reservation `1a652f7a-fa51-480a-9530-43b02e6b5cf0` remain exactly unchanged: limit100 / held100 / spent0, actual cost null. Persisted monthly limit156 / held156 / spent0; remaining application allowance **0 cents**. **Invoice cost remains unknown**; successful responses and token usage do not release holds. Quote expiry was checked against actual UTC before execution; no fake clock.

## Fresh checks and limits

Established no-network disposable PostgreSQL17 harness: **typecheck, lint, build, 224 unit / 166 integration / 2 E2E passed**, exit0. Log `/home/ubuntu/.hermes/cache/scratch/po-56-full.log`; RED log `po-56-red.log`. Existing passing retired transport fixture still logs `TypeError: pool.query is not a function`; not warning-free. Separate default CLI preflight ran network-none with no credentials/DB mounts. Existing service-account identity/project and root:20001 0440 permissions verified without printing secret material. Workspace setup --check succeeded; its refresh and runner/verifier OAuth exchanges are auth, not extra paid inference.

**Boundary:** real OCR, Vertex, handlers, sync and Google destinations; scanner/staged intake and WhatsApp remain explicitly synthetic/recorded. Not a deployed independent worker/public webhook/media/whole-PRD acceptance. P5.6's connected save/readback subset is now complete; its separate cleanup-test requirement remains open because artifacts were retained for owner/parent review and no delete/trash operation was executed. No broad P5.1, P3.7 or production-ready claim.
