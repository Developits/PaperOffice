# Verified EUR pricing and bounded approval handoff — 2026-11-27

## Result

After the owner enabled Cloud Billing API in `clever-rite-515818-b7` (consumer `975887538341`), existing service-account authentication and read-only public catalog retrieval succeeded at **2026-11-27T09:00:03.548156+00:00**. No API/IAM/billing setting was changed by the agent. An initial `cloud-platform.read-only` token was rejected as `ACCESS_TOKEN_SCOPE_INSUFFICIENT`; the documented **`cloud-billing.readonly`** scope succeeded. This was not a reason to grant IAM or retry inference.

The bounded reader followed all pagination (maximum 100 pages/path, 5,000 items/page): **11 successful pages** across service discovery and eight matched services; Vertex AI had **10,270 SKUs**, Document AI **25**. All matched OCR/3.1-Lite SKU expressions, exact IDs, tiers, units, effective dates and geography are retained as public metadata in [EUR_PRICING_CATALOG.json](EUR_PRICING_CATALOG.json); selected evidence and integer-cent arithmetic are in [EUR_PRICING_EVIDENCE.json](EUR_PRICING_EVIDENCE.json). No zero matches were treated as a zero price.

Credentials stayed at `/etc/paperoffice/google/service-account.json`, checked by no-follow descriptor/fstat as regular `root:20001`, **0440**, bounded below 64 KiB; existing venv Python was discovered before sudo. Neither key contents nor OAuth tokens were logged/copied. Catalog GETs used no redirects. Only OAuth exchange and public billing-catalog reads ran: **zero OCR, generateContent, countTokens or Workspace calls**; no ledger access/change, reset, new allowance or original student data.

## Exact standard list rates (EUR, effective 2026-11-26T08:00:00Z)

| Service / SKU | Billable usage unit | Tiers / exact EUR rate |
|---|---|---|
| Document AI `03C7-7B42-6CC7`, Number of pages processed for OCR processor | `count`, base `count`, conversion 1; display quantity 1,000 | start 0: 0; start 1,000: **0.001347149/page**; start 5,000,000: **0.000538859/page** |
| Document AI `0DE5-D760-0B59`, premium OCR add-ons | same page unit | start 0: **0.005388599/page**; retained for completeness, **not requested** |
| Vertex AI `35D1-0973-0F96`, Gemini 3.1 Flash Lite **Regional Text Input - Predictions** | `count`, base `count`, conversion 1; display quantity 1,000,000 | start 0: **0.000000246/token**, or **€0.246/million** |
| Vertex AI `4476-E8B6-F0E6`, Gemini 3.1 Flash Lite **Regional Text Output - Predictions** | same token unit | start 0: **0.000001481/token**, or **€1.481/million**, response **and reasoning** |

Public catalog geography fields say `global` even on the **Regional** Vertex descriptions; this is SKU distribution metadata, not permission to use the cheaper **Global** endpoint SKU. The official pricing table separates global/non-global; EU multi-region `eu` is non-global. No tuned, image-model, audio, cache, priority, Flex/batch/deferred or committed-use price was selected. No free tier, promotional credit, remaining allowance or negotiated discount assumed. OCR is the existing London `europe-west2` Enterprise OCR processor, raw one-page PDF only, no `processOptions`/premium addons.

## Defensible whole-request bounds

**Serialized bytes are not tokens.** The 65,536-byte request cap remains independently checked. A minimal tested quote alternative now prices the **entire documented 1,048,576-token context** for the exact pinned `gemini-3.1-flash-lite` / `eu` endpoint. Use `inputTokenBound: "GEMINI_3_1_FLASH_LITE_FULL_CONTEXT"`, `maxInputTokens: 1048576`, **`utf8BytesBoundInputTokens: false`**. It refuses a smaller context, different model/location/project scope or absent bound. This conservatively covers the complete real OCR-dependent prompt and response-schema overhead without inventing a tokenizer ratio. Actual OCR text is capped at 6,000 characters; the placeholder preflight is not real OCR or a token measurement.

The exact request already sends **`maxOutputTokens: 4096`, `candidateCount: 1`, `thinkingConfig: {thinkingLevel: "MINIMAL"}`**. Google's current **generateContent** thinking guide (not its default Interactions tab) explicitly states that `max_output_tokens` is an infrastructure-enforced hard cutoff **including thought tokens**; this corroborates Vertex's `maxOutputTokens` response-generation parameter and its current supported MINIMAL model contract. MINIMAL is **not fully thinking-off**; `thinkingBudget: 0` is not substituted for this Gemini 3 model. Runtime also freezes admission if actual candidate+thinking usage exceeds the quoted cap. No tools, grounding, explicit cache, continuation, candidate multiplication, fallback or paid retry.

CountTokens is **officially free** on the Vertex Count Tokens page, and the exact model lists support. It was **not invoked**: the actual OCR-derived request does not exist yet, a stub would not prove its count, and the full-context quote removes this dependency. No paid counting/model generation was smuggled into pricing discovery.

## Concrete approval request — not granted or provisioned

**Approve at most an additional €0.56 (56 cumulative EUR cents) for exactly two one-page synthetic OCR requests plus two Vertex calls, zero retries, in project `clever-rite-515818-b7`:**

- OCR: two synthetic passport/HSC PDFs, `europe-west2`, processor `6b43766029d02cb3`; one page per call, raw PDF only. Each cost upper bound **€0.001347149**, round **each** reservation up to **€0.01**.
- Vertex: two calls to **`gemini-3.1-flash-lite`**, EU multi-region **`eu`**, hostname `aiplatform.eu.rep.googleapis.com`; each priced at **1,048,576 input tokens + 4,096 output including thinking tokens**, although actual text will be much shorter. Each: `1048576 × 0.000000246 + 4096 × 0.000001481 = €0.264015872`, round **each** reservation up to **€0.27**.
- Total cumulative additional authorization: **`2 × 1 + 2 × 27 = 56 cents`**. The existing **100 cents HELD/unresolved stays held and is not reused/reset**. No new UUID/allowance row was created. Quote review expires **2026-11-28T00:00:00Z**; refresh prices after that.
- For the connected journey, separately approve only Own DEMO spreadsheet `154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI`, new tab `GENUINE PROVIDER ACCEPTANCE V1`, Drive root `1q7C79rNxNR-I1hTHzzLFbkCgOkAirqzH`, two synthetic binary saves and same-row readback. No source Sheets/student data, sharing changes, real WhatsApp, public intake or deployment effects. This task performed none of those writes.

This is a public list-price application reservation proposal, **not an invoice/tax guarantee**. Billing-account currency/negotiated terms/tax and unrelated Cloud usage were not inspected. Parent must independently read evidence/math, inspect the request/quote and preserved ledger continuity, approve isolated mounts/evidence retention/app DB, and obtain the owner's explicit exact-scope approval before provisioning/executing anything. P5.6 remains unaccepted until a genuine journey and independent readback succeed.

## Verification

Observed RED: full-context false-byte-attestation quote rejected; no-network plan still advertised 65,536 input tokens. Minimal GREEN fixes only in `src/security/financial-guard.ts` and `src/runtime/connected-acceptance.ts`, new `tests/unit/model-context-quote.test.ts`. Established no-egress/disposable PostgreSQL17 harness: **typecheck, lint, build, 8 focused unit tests, 43 focused integration tests and genuine CLI `--preflight` passed**, exit 0. Log `/home/ubuntu/.hermes/cache/scratch/po-eur-pricing-checks.log`. Full suite deliberately not rerun; earlier totals remain historical, not this task's result. No commits or unrelated dirty-worktree changes discarded.

## Official references

- https://docs.cloud.google.com/billing/docs/reference/rest/v1/services.skus/list
- https://cloud.google.com/model-garden/pricing
- https://cloud.google.com/products/document-ai/pricing
- https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-1-flash-lite
- https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking
- https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/models/inference
- https://aistudio.google.com/docs/thinking?generate-content=true — hard combined output/thought cutoff and Gemini 3 MINIMAL semantics; deliberately selected generateContent, not Interactions
- https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/get-token-count — “There is no charge ... for using the CountTokens API.”
