# Owner-specific routing — local synthetic acceptance only

## Scope and outcome (2026-11-27)

This verifies a **P5.1/P5.6 subset**, not either whole task and not real Google acceptance. PRD v3 owner codes remain exactly `Own` and `Mukter`. The user's word “direct” is not a third code and has **not** been silently assigned to a business owner. The actual owner-specific DEMO destinations and permissions remain user approval/configuration gates.

Source inspection found:

- `owners.drive_root_id` and `applications.owner_id` select Drive routing. Previously `ensureDefaultOwners` substituted made-up `root-mukter`/`root-own` values when startup roots were empty, overwriting already configured mappings.
- Full-live runtime previously constructed one global `SHEETS_ID`/`SHEETS_TAB` adapter for every owner. There was no authoritative owner-specific Sheets mapping.
- Sync accepted a non-null owner without checking `owner_approved_at`, active status or the PRD owner whitelist; it reused sheet row numbers without checking exact spreadsheet/tab and could reuse a conflicting persisted folder receipt.
- Drive case-key lookup searched across accessible parents; an equal key in another root could be selected.
- Sheets A1 ranges did not quote spaces/apostrophes in tab titles.

Small production changes now retain exact configured roots on empty startup input (new unconfigured roots stay empty), deny missing approval/inactive/unknown owner/missing or shared active root/conflicting folder receipt/changed spreadsheet or tab before provider calls, scope Drive country/student case-key lookup to the expected parent, and quote complex Sheets tab titles. A denial marks the sync `REVIEW` / `PRECONDITION_FAILED`.

## Explicit production mapping, not a source-sheet inference

Full-live runtime requires `OWNER_SHEETS_ROUTES_JSON`, keyed by the exact PRD owner codes, with distinct spreadsheet IDs. Missing/unknown keys, invalid JSON, empty or padded values, and a shared destination spreadsheet are rejected as `OWNER_SHEETS_CONFIGURATION_REQUIRED`. Production builds real owner-bound `SheetsRestAdapter`s; the actual job processor passes the map to sync. Mock compatibility retains the old single-Sheet context; full-live construction supplies the required map. Messaging-only returns before Workspace construction and is unchanged.

**Synthetic schema example only — these values are not usable Google IDs:**

```json
{
  "Own": {"spreadsheetId": "SYNTHETIC_OWN_DEMO_NOT_STUDENT_SOURCE", "tab": "SYNTHETIC DEMO"},
  "Mukter": {"spreadsheetId": "SYNTHETIC_MUKTER_DEMO_NOT_STUDENT_SOURCE", "tab": "SYNTHETIC DEMO"}
}
```

The full-live sync path does not fall back to `SHEETS_ID`, does not query a source/student spreadsheet to infer ownership, and never uses student input or AI labels to pick an owner. A persisted student's spreadsheet/tab cannot silently change; a changed mapping needs a separately approved migration. No actual `.env`, credential file, real Drive root, spreadsheet, student record or live Google permissions were queried for this slice.

## Executed acceptance

`tests/integration/owner-routing.test.ts` seeds unmistakably synthetic confirmed passport/identity/assignment data, then calls the **real inbound handler → administrator approval handler → durable jobs → real dispatcher/processor → sync saga → production Drive and Sheets REST adapters** against a real loopback HTTP server. This is not the simulation job path. Confirmations and the second-document sync input are seeded to bound this routing slice; OCR, media intake, real signed webhook ingress and a separate pg-boss worker process are not newly claimed by this test.

The acceptance proves for **both owners**, in one database:

- Unallowlisted approval text cannot assign ownership; authorized case/token approval assigns it; a conflicting second approval is rejected.
- Owner-specific Drive root → country → student folder; two permanent synthetic files under the matching student's folder.
- Separate exact destination spreadsheet IDs; both can independently use row **2**. UUID and owner values are read back from the matching fake destination; the second document updates the same row.
- Forced Sheets HTTP 503 after Drive upload, then durable job retry: no duplicate binary or row. Completed-job replay makes no provider requests.
- Four successful sync receipts and two row receipts, one per owner; the intentionally configured `SYNTHETIC_SOURCE_NEVER_REQUEST` global adapter receives **zero** HTTP requests.
- Separate real HTTP regressions reject unscoped foreign-folder reuse and assert apostrophe-escaped A1 tab ranges.

`tests/integration/phase5-sync.test.ts` additionally denies unapproved, inactive, unknown, empty-root, shared-root, wrong-spreadsheet, wrong-tab and conflicting-folder routes before **any** external call. Existing retry, wrong UUID and archive regressions continue passing.

## TDD and commands

All commands were run from `/home/ubuntu/projects/PaperOffice` through the **existing**, unchanged isolated PostgreSQL **17** harness:

```sh
python3 deploy/native-scanner/verify-checks.py --command 'npm run test:integration -- --configLoader native --cache=false tests/integration/phase5-sync.test.ts'
python3 deploy/native-scanner/verify-checks.py --command 'npm run test:integration -- --configLoader native --cache=false tests/integration/owner-routing.test.ts'
python3 deploy/native-scanner/verify-checks.py
```

Observed behavioral REDs before fixes:

1. Six unsafe route cases reached `EXTERNAL_CALL_BEFORE_ROUTE_CHECK` instead of `PRECONDITION_FAILED`.
2. Empty startup roots changed `root-m` to invented `root-mukter`; shared active roots reached external calls.
3. Foreign-root case-key lookup returned `SYNTHETIC_FOREIGN_FOLDER`.
4. Owner-specific acceptance expected `SYNTHETIC_MUKTER_DEMO_NOT_STUDENT_SOURCE` but received the `Own` destination: this was the real cross-owner global-Sheet gap before production map wiring.
5. Complex tab HTTP range was `Synthetic's Demo!A2` rather than `'Synthetic''s Demo'!A2`.
6. The new map unit test initially failed to import the not-yet-created routing module, then passed with the strict parser/factory. Intermediate acceptance fixture type/schema mistakes were corrected; those are not counted as behavioral RED evidence.

Final combined harness execution **exit 0** (2026-11-27, start 06:52 UTC):

| Check | Observed result |
|---|---|
| Typecheck | pass |
| ESLint | pass |
| TypeScript build | pass, output only `/scratch/dist` |
| Unit | **29 files / 214 tests passed** |
| Integration | **29 files / 160 tests passed** |
| E2E | **1 file / 2 tests passed** |

The known unrelated passing retired transport unit fixture still emits `TypeError: pool.query is not a function`; this is not a warning-free claim. The harness uses no external network, an isolated loopback namespace shared only with its disposable PostgreSQL, an explicit empty-environment allowlist, read-only selected repo/toolchain mounts, scratch-only writes, 1 CPU, 96-PID and memory/file/time limits. Its `finally` removes and reads back only its unique disposable container names. No pilot database, live container, or host service is restarted or queried. No package installation or broad framework added.

## Remaining gates — do not enable live writes

- Owner must state whether “direct” corresponds to `Own`, and approve the exact **separate DEMO** spreadsheet IDs/tab titles and Drive roots for `Own` and `Mukter`. Do not paste student records or credentials into chat. Source/student spreadsheets must remain separate and unused for this acceptance; configuration cannot infer which supplied ID is a source sheet.
- Approve restricted Workspace membership/OAuth identity, sharing, header contract, protected columns and safe unused row-allocator initialization. No live permissions/header initialization was performed. The existing `validateHeaders` method remains an explicit setup operation, not a new claim of runtime header auto-validation.
- Explicitly approve any existing-record migration before changing stored destinations. No adoption, ownership reassignment or migration was performed.
- Run separately authorized real-Google synthetic passport → approval → folder/row → second document → same row, inspect exact readbacks, then approved cleanup. This file does **not** satisfy P5.6 live sandbox acceptance.
- Existing sync lease/concurrent-writer/process-death guarantees are not newly audited here. Authorization is checked before this sync attempt's first provider effect; revocation cannot recall a request already in flight.
- No financial/auth/verification scripts or credentials changed. Paid OCR/AI, real documents, live Google mutations, attachment enablement, pilot restart, commit and push were not performed. Existing dirty changes were preserved; `src/config.ts`, `src/runtime/providers.ts`, `src/jobs/processor.ts` and `.env.example` received narrow additive routing hunks only.
