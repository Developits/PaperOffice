# Genuine-provider connected acceptance readiness (not executed live)

## Delivered boundary

`scripts/genuine-connected-acceptance.ts` defaults to `--preflight`. It prints the two exact synthetic OCR request bodies, the exact Vertex endpoint/schema/generation templates, scopes, bounds and approval requirements, then exits **before credentials, database access or network**. Actual Vertex prompt bytes depend on the not-yet-produced OCR text; the placeholder is explicitly labelled, not a fabricated provider result. Maximum accepted OCR text is 6,000 characters; quote admission independently caps complete serialized request bytes at 65,536 and conservatively prices the full documented 1,048,576-token model context, plus 4,096 total generated tokens including billed thinking. Bytes are not asserted to equal tokens. No tools, grounding, cache creation or automatic paid retries.

After **new explicit owner approval**, `--execute-approved` uses production service-account auth, DocumentAiRest and VertexAiRest, not the synthetic transport in the old runner. The old `google-connected-demo.ts` stays explicitly offline-AI/live-Workspace historical acceptance; it is not silently upgraded or rerun. Genuine acceptance uses one Own synthetic student and two generated one-page PDFs (passport, HSC). Exact fixture bytes are checked before OCR. No arbitrary input, source Sheets, real student data, public intake, real WhatsApp delivery or production deployment.

The journey uses normal inbound onboarding/consent, staged attachment admission, production extraction and review generation, a real student EDIT/token rotation/CONFIRM, real case-bound admin APPROVE, and the durable sync dispatcher/processor. It requires actual provider-extracted passport identity and HSC GPA/scale before continuing; an all-missing response cannot pass by relying on corrections. Scanner/staging admission and recorded WhatsApp remain explicit synthetic boundaries. The first save and second-document same-row update are read back; uploaded bytes and owner-root ancestry are checked. Destination is only Own DEMO spreadsheet `154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI`, new tab `GENUINE PROVIDER ACCEPTANCE V1`, Drive root `1q7C79rNxNR-I1hTHzzLFbkCgOkAirqzH`. Existing tabs/rows are never overwritten. Mukter routing remains defined for existing owner configuration but this paid proposal creates no Mukter tab/document/student.

## Full provider evidence — missing-capture regression fixed in the new path

`RetryOptions.captureResponse` is awaited before status handling or JSON parsing. Raw OCR layout/extra fields and full Vertex response/usage are retained, including malformed/HTTP-error bodies, not just text hashes. The callback persists encrypted JSON using the existing AES-GCM EncryptedFilesystemStorage, with status, sanitized request ID, receipt time and body hash. Auth exchanges are **not** captured. No credentials, request authorization headers or provider bodies are logged. Capture failure denies continuation without retry; financial holds remain intact. A lost response cannot be recreated and remains an unresolved held outcome.

Private runtime storage is `/private/connected-acceptance/staging`, with encrypted evidence under `evidence/<approved-run-id>/`. It must be an out-of-Git, private, persistent operator-mounted directory (0700, no untrusted symlinks). The separate persistent 32-byte encryption key must be mounted read-only at `/run/acceptance/evidence.key` (0600 owner-only); losing it makes workflow/evidence unreadable. No key is generated, printed or stored in Git by this runner. Retain encrypted evidence and its key privately through billing reconciliation and independent acceptance review; confirm retention/backup policy before execution. An exclusive durable `execution.claim` refuses parallel/repeated CLI runs; never remove it to retry a held attempt. A failed run is an investigation gate, not permission to regenerate approval.

## Financial admission and operator preparation

No new allowance, authorization row, migration on an existing ledger, reconciliation, reset or paid transmission occurred in this task. The prior `6e6146ce-1d2b-4cf9-9567-202611270001` authorization remains **100 cents HELD/unresolved** according to existing evidence; the runner explicitly rejects that ID. Its missing OCR body remains missing. No billing/no-charge inference is made from HTTP status or published pricing text.

The execution factory requires a separately operator-provisioned UUID and exact immutable authorization evidence beginning:

`SYNTHETIC_CONNECTED_2_OCR_PAGES_2_VERTEX_GEMINI_3_1_FLASH_LITE_EU_NO_RETRIES:<owner approval reference>`

It checks the durable row, requires zero spent/held for this new approval and verifies that `2 * (OCR whole-request quote + Vertex whole-request quote)` fits its immutable ceiling before auth. The existing financial guard reserves every actual transmission in the **same preserved ledger**, cumulatively across providers plus the monthly ceiling. No financial state is copied to the disposable app database. Existing SQL ceiling remains 100 cents per run; this is not a suggested/approved new allowance or a verified provider quote. If reviewed quotes do not fit, do not execute or raise the ceiling here.

Required mounts / identities, all for a separately approved isolated invocation:

| Container path | Required operator provision |
|---|---|
| `/ledger-socket` | Preserved existing OCR-verification ledger Unix socket, database `ocr_verification`, user `verification`; no reset/replacement ledger |
| `/acceptance-socket` | New isolated PostgreSQL **17** application database `po_genuine_acceptance`, user `synthetic`, initially empty; never pilot DB |
| `/private/connected-acceptance` | Private persistent encrypted staging/evidence directory, retained after container exit |
| `/run/acceptance/evidence.key` | Persistent private 32-byte data key, owner-only, read-only mount |
| `/run/acceptance/approval.json` | Private bounded operator-reviewed configuration `{runId, approvalEvidence, quotes}`; genuine approval reference and two exact EUR quote scopes, no fixture prices |
| `/run/acceptance/workspace-token.json` | Existing approved Workspace OAuth token file, read-only, private; no OAuth grant changes |
| `/run/secrets/google/service-account.json` | Existing `/etc/paperoffice/google/service-account.json`, read-only mount, supplemental group **20001** |

Read-only host metadata was verified: service-account file is `root:20001`, mode **0440**. Contents were not printed, no credential generation/change, token exchange or Cloud IAM/API mutation was performed. Mount prepared app/source/dependencies read-only in the established Node 26 image and use its installed `tsx` to run the script. Do not use the offline verification harness as a live launcher: it intentionally has no credentials/egress. No live launcher was executed. Parent must independently verify all mount permissions, ledger identity/continuity, current IAM/billing, pending claims and new authorization readback before asking/executing paid approval.

## Model and current authoritative evidence

Recommendation (not activated): exact GA **`gemini-3.1-flash-lite`**, location **`eu`**, endpoint **`https://aiplatform.eu.rep.googleapis.com`**. This is an EU **multi-region**, not London `europe-west2`, and needs explicit location approval. Current documentation calls 3.1 Flash-Lite its most cost-efficient Gemini model, supports structured output and MINIMAL thinking, lists GA release May 7, 2026 and retirement May 7, 2027 or later. The 2.5 Flash-Lite page lists retirement October 20, 2026, so it was deliberately **not** selected despite being a familiar old low-cost model. Project-level model access/quota was not independently probed.

Primary pages were discovered with web_search and read using web_extract on 2026-11-27. Google's old Vertex URLs redirect to the current platform documentation; the redirect destinations below are the evidence, not a guessed API migration:

- [3.1 Flash-Lite model, GA/lifecycle/regions/capabilities](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-1-flash-lite) (page updated 2026-11-24).
- [2.5 Flash-Lite retirement](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/2-5-flash-lite).
- [Endpoint locations, multi-region hostname table and REST path](https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/locations): `eu` uses `aiplatform.eu.rep.googleapis.com`, **not** invented `eu-aiplatform.googleapis.com`. Production runtime endpoint construction now handles the documented multi-region/global forms too.
- [Thinking parameters](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking): Gemini 3 uses `thinkingLevel`, not the old `thinkingBudget: 0`; thinking is billed. The adapter sends MINIMAL for this exact selected model, excludes thought parts from extracted JSON, rejects incomplete finishes and checks generated plus thinking usage against the reviewed bound.
- [Google model pricing](https://cloud.google.com/model-garden/pricing): retrieved standard table lists 3.1 Flash-Lite text non-global USD **$0.275 input / $1.65 output including reasoning per million tokens**; it also states non-USD customers use local-currency SKUs. These are documentation observations, **not an EUR quote**; promotional footnotes are not assumed credits.
- [Document AI pricing](https://cloud.google.com/products/document-ai/pricing): Enterprise OCR table and local-currency SKU requirement. No assumed free tier or discount is used.

**EUR whole-request quote verified; owner approval remains pending.** Existing SA read-only authenticated Billing Catalog EUR pagination succeeded after owner API enablement. Exact selected SKU evidence, tiers/units/geography/as-of, conservative full-context input bound, official combined thinking/output cap and concrete **56-cent additional approval request** are in [EUR_PRICING_HANDOFF.md](EUR_PRICING_HANDOFF.md) / [EUR_PRICING_EVIDENCE.json](EUR_PRICING_EVIDENCE.json). Each OCR request reserves 1 cent; each Vertex request reserves 27 cents; two of each total 56 cents. No free-tier/credit assumption, paid call, countTokens call, new allowance, ledger mutation or Workspace write. The existing unresolved 100 cents remains held. Public list-price proposal is separate from invoice/tax/contract and unrelated-spend guarantees.

## Durable validation-warning history

Migration `0008_extraction_warnings.sql` adds encrypted `cipher_warnings` to each extraction revision. Production extraction stores semantic/provider/MRZ warnings in the same transaction as candidates. Initial batch review and corrected-revision review render those original extraction warnings, preserving them after EDIT rather than silently dropping them. Existing NULL history is explicitly shown as `HISTORICAL_WARNINGS_NOT_CAPTURED`; nothing is backfilled/fabricated. This migration was applied only in disposable test PostgreSQL, not pilot/ledger state. Warning history is evidence, not an authenticity decision or a substitute for staff resolution of significant conflicts.

## Verified offline / remaining live gates

Observed RED: raw response capture absent; persistence failure returned success; warning column absent; actual outgoing review dropped MRZ warning; billed thought usage escaped bound; production EU endpoint helper missing. GREEN: current existing `sudo -n docker`/network-isolated PostgreSQL17 harness passed typecheck, ESLint, build, **221 unit / 165 integration / 2 E2E** tests. Full log: `/home/ubuntu/.hermes/cache/scratch/po-genuine-readiness-final.log`. The pre-existing passing retired transport unit fixture still prints `TypeError: pool.query is not a function`; this is not warning-free verification. Genuine CLI `--preflight` was actually exercised in the same no-egress harness; synthetic adapter contract tests prove encrypted raw capture, OCR-to-Vertex input continuity, committed cumulative holds, no retries/fallback and denial of the prior approval. Real OCR/Vertex/Workspace acceptance has **not** run in this task.

Before live acceptance: parent independent code/preflight review; verified complete EUR quotes; exact scoped owner paid approval plus separately stated additional allowance; approved isolated app DB/mount preparation and preserved ledger readback; approved new synthetic DEMO destination operations; secure evidence retention/key backup. No production restart/public attachments/live WhatsApp/source Sheet access is included.

### Bounded approval handoff to parent (not yet a spend request)

Proposed operation is **2 OCR pages + 2 Vertex calls**, exactly one synthetic passport and one synthetic HSC page for one Own DEMO student; **zero automatic retries**. OCR: supplied London processor. Vertex: `gemini-3.1-flash-lite`, EU multi-region `eu`, 1,048,576 input-token full-context quote, independent 65,536 serialized-byte cap and 4,096 generation ceiling per call including billed thinking. Genuine new tab and two synthetic binary saves, same-row readback, no source data or sharing changes.

**Conservative EUR quote: €0.001347149 per one-page OCR request, €0.264015872 per Vertex request (full 1,048,576-token context plus 4,096 combined response/thinking). Round each reservation up: 1 cent OCR, 27 cents Vertex. Request explicit additional cumulative allowance of €0.56 for exactly two of each, zero retries, separately from existing unresolved 100 cents. No approval or allowance has been granted/provisioned.** Quote review expiry 2026-11-28T00:00:00Z. Parent independently checks catalog/math, model/request contract, preserved ledger, preparation and destination effects before paid execution. P5.6 remains open.
