# Connected extraction-stage DEMO — explicit synthetic AI, not real OCR replay

> New genuine-provider runner readiness is documented in [GENUINE_CONNECTED_ACCEPTANCE.md](GENUINE_CONNECTED_ACCEPTANCE.md). It has not been executed live; this page remains historical synthetic-AI acceptance evidence. The prior OCR body remains missing and the 100-cent hold remains unresolved.

## Accepted scope (2026-11-27)

The next stage no longer inserts extracted values, field candidates, or confirmation snapshots into repositories. `scripts/google-connected-demo.ts --execute-synthetic-vertex-demo` admits synthetic attachments through the normal inbound handler, supplies private scanned staging at the fixture boundary, calls the production extraction processor, and uses **the actual `VertexAiRest` adapter with an intercepted, explicitly synthetic transport**. Both OCR input and Vertex response are synthetic. The response returns every requested field as `not_found`; identity values enter only through normal student `EDIT` messages, followed by exact-revision `CONFIRM`.

The existing production schema parser/semantic validator creates extraction records and encrypted candidates. The batch service opens reviews; a missing-identity confirmation now stays editable rather than consuming its confirmation. The real student handler creates the administrator assignment request, and case/token-bound administrator approval unlocks the production durable sync dispatcher/processor and real Google REST adapters. A second HSC document goes through extraction/review/confirmation and updates the same row, retaining blank academic fields rather than inventing grades. This is **synthetic AI transport acceptance plus live Google acceptance**, not accepted real extraction or a live end-to-end journey.

Fixture boundaries: staging admission/scanner outcome, OCR result, Vertex HTTP response, and recorded (not transmitted) WhatsApp. The extraction processor is called directly; sync uses durable jobs and the normal dispatcher. Existing full-pipeline tests separately exercise durable extraction jobs. No new live OCR, Vertex, or WhatsApp transmission occurred. Four Vertex fixture invocations are not paid requests. Financial records inside this disposable fixture database are synthetic adapter-admission test data only; the real authorization ledger was not mounted, started, reset, reconciled, or replenished.

## Live Google output and independent readback

Existing authorized DEMO spreadsheets only; new tab **CONNECTED SYNTHETIC AI V2**. Prior `SYNTHETIC DEMO` tabs/rows/folders were preserved. New student folders are under the already-approved DEMO owner roots, not source/student roots.

- Own row 2: https://docs.google.com/spreadsheets/d/154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI/edit#gid=1283056196&range=A2
- Own folder: https://drive.google.com/drive/folders/1PsZmZkGV4WtFqpQItgV7gYfuOtsx_Y0D
- Mukter row 2: https://docs.google.com/spreadsheets/d/1JD1MbyQXA15lgq7S21G3dFu2YZHo494WOOlZwt_AhB8/edit#gid=583810877&range=A2
- Mukter folder: https://drive.google.com/drive/folders/1oGm5PyxllE3lNJboXNa4ySB8Honeh13U

The application produced four `SUCCEEDED` sync receipts, one student row per owner, and two files per student folder. Independent live GETs verified the exact tab IDs, row UUID/owner/count, blank HSC GPA, owner/country/student ancestry, each file's parent, and all downloaded bytes against the generated 653-byte fixture. Exact document IDs and SHA-256 hashes are in `GOOGLE_CONNECTED_DEMO_EVIDENCE.json` and `GOOGLE_CONNECTED_DEMO_READBACK.json`.

The first bounded run exposed the invalid-confirmation bug before any document/row sync: missing identity was reported as confirmed and the review token was consumed, making the suggested EDIT impossible. It left only header tabs named `CONNECTED SYNTHETIC AI` in the two existing DEMO spreadsheets. They are intentionally preserved. The successful V2 run used a separate disposable application database and new tabs, never a replacement paid authorization. The completed runner is single-use and refuses existing applications or existing V2 tabs; do not blindly rerun it.

## Production fixes and tests

1. `src/conversation/messages.ts`: check passport name, minimally usable passport number, and recognized nationality **before** confirming/merging fields. Invalid/missing identity leaves the exact review OPEN, emits an actionable EDIT prompt and creates no owner assignment or sync. This also prevents unrecognized three-letter nationality strings from passing merely because their length is three. Edits rotate revision tokens; stale tokens remain denied.
2. `src/jobs/extract.ts`: if AI/schema/extraction fails, release derivative staging quota so a blocked AI dependency cannot accumulate pending disk reservations. This does **not** release financial holds or authorize retries.

TDD RED was observed for each fix: invalid confirmation returned `REVIEW_CONFIRMED`; missing AI left one PENDING staging reservation. GREEN covered missing identity, invalid `ZZZ` nationality, student correction, stale-code rejection, owner gate, and missing-AI failure without fabricated candidates/extractions.

Fresh unchanged harness `python3 deploy/native-scanner/verify-checks.py` exited 0: typecheck, ESLint, scratch build, **214 unit / 162 integration / 2 E2E tests passed**. The pre-existing passing retired transport unit fixture still prints `TypeError: pool.query is not a function`; this is not a warning-free claim. Harness execution used isolated PostgreSQL 17 and no external network. The live DEMO application used only its own network-isolated PostgreSQL 17 socket database, not pilot data. Its database was privately checkpointed and its task-owned container removed; absence was read back. Private receipts/readback/checkpoint: `/home/ubuntu/.hermes/cache/scratch/po-connected-demo/`.

## Exact remaining blocker — no recorded replay claimed

Inspection of the prior `deleg_233fda0e` log, documented private scratch directory, and the OCR runner found only the real HTTP200/page-count/text-hash receipt. `runSyntheticOcrVerification` discards the returned `OcrResult` and returns a hash, not OCR text/layout or the provider response. No recorded real OCR body or Vertex response was found at those evidence locations. A SHA-256 cannot reconstruct the original response. **This execution did not recreate plausible OCR text, relabel generated text as a captured response, or retry the paid call.**

The prior actual OCR input was the generic synthetic page `PAPEROFFICE SYNTHETIC OCR / Verification only - no personal data.` It contains no passport identity or academic facts. Even a recovered response would not establish real passport field extraction. The intended PRD path is Document AI OCR then Gemini Flash on Vertex; no regex/MRZ replacement was introduced.

For a genuine next acceptance run:

- Recover the actual OCR body if another private copy exists. Label reuse as **recorded replay**, bind it to the original input/hash, and keep live OCR distinct.
- Select and approve an exact available stable Gemini Flash model and Vertex region; OCR's `europe-west2` region does not authorize a Vertex region/model. No production model was selected by this fixture.
- Verify model-specific current EUR pricing, all billable input/output/thinking bounds and request-schema overhead; supply the existing financial guard an operator-reviewed whole-request quote.
- The existing EUR1 authorization is still entirely **100 cents HELD**, unresolved. Current execution grants no new spend. Obtain attributed final-cost/no-charge reconciliation and fresh explicit scoped authorization before any later paid request; never release by timeout, reset the ledger, or create a new authorization to reuse this allowance.
- Use suitable wholly synthetic passport/academic source pages and capture the real provider outputs privately. Then exercise real extraction, validation warnings, corrections, owner approval and same-row second-document save. Current semantic warnings are returned by extraction but are not durably rendered as complete warning history in review messages; that part remains unaccepted.

P5.6 stays open. No public attachment enablement, live WhatsApp send, pilot configuration change/restart, source-Sheets access, new sharing, commit or push occurred.
