# Offline Extraction & Classification Benchmark (P3.7 Pre-Live Harness)

**Mode:** `offline-synthetic-mock` (zero paid calls, zero network egress, 100% synthetic fixtures)  
**Date:** 2026-11-30  
**Owner threshold approval:** **Pending** (`P3.7` remains unchecked until separately authorized live/recorded Document AI + Vertex AI benchmark execution and owner sign-off)

## Purpose and Scope

This harness implements the repeatable benchmark engine and synthetic multilingual adversarial corpus for `P3.7`:

- **Engine:** `src/benchmarks/extraction-benchmark.ts` (provider-agnostic over `OcrProvider` / `ExtractionProvider`, reusable for future separately approved live or recorded provider runs)
- **Synthetic corpus:** `tests/fixtures/synthetic/extraction-benchmark-corpus.ts` (18 English/Bengali/Italian synthetic fixtures + 3 hostile-model adversarial cases; no real student data or identifiers)
- **CLI runner:** `scripts/benchmark-extraction.ts` (`npm run benchmark:extraction`)
- **Unit regressions:** `tests/unit/extraction-benchmark.test.ts`

## Reproducible Command

```bash
python3 deploy/native-scanner/verify-checks.py --command 'npm run benchmark:extraction'
```

## Hardening Landed in This Slice

1. **Semantic validation firewall (`src/schemas/documents.ts`):**
   - Strips and flags undeclared/prompt-injected fields (`UNDECLARED_FIELD_STRIPPED:<key>`) outside the document category's schema (preserving domain-scoped legacy aliases for compatibility).
   - Flags `MISSING_EVIDENCE_ANCHOR:<field>` when `status='found'` has null/blank `evidence` on non-file-only documents.
   - Validates `iso3` (`INVALID_ISO3_CODE:<field>`), `boolean_text` (`INVALID_BOOLEAN_TEXT:<field>`), `FOUND_WITH_NULL_VALUE:<field>`, and `MISSING_NOT_FOUND_REASON:<field>`.
2. **Multilingual & v2 classification (`src/conversation/classification.ts`):**
   - Added `BACHELOR_SYLLABUS` and Bengali/Italian keywords.
   - Resolved a Bengali HSC/SSC substring collision discovered by the benchmark confusion matrix (`মাধ্যমিক সনদ` inside `উচ্চ মাধ্যমিক সনদ`) by dropping strictly-subsumed keyword matches while still failing closed to `UNKNOWN` (`AMBIGUOUS_TEXT_MATCH`) on cross-category prompt injections.
3. **Vertex prompt framing (`src/adapters/vertex-ai-rest.ts`):**
   - Wrapped untrusted OCR text in explicit `BEGIN_UNTRUSTED_OCR_TEXT` / `END_UNTRUSTED_OCR_TEXT` delimiters with zero tools/toolConfig and strict `responseSchema`.

## Observed Offline Synthetic Results (`MockDocumentAi` + `MockVertexAi`)

| Metric | Observed Value |
|---|---|
| Synthetic fixtures | 18 (English, Bengali, Italian; includes expired/bad-MRZ, non-IELTS, filename-only, and 3 OCR prompt-injection fixtures) |
| Per-field exact normalized accuracy | **63 / 63 (1.0000)** (preserves leading zeros on `passport_number`) |
| Missing-value precision / recall | **14 / 14 (1.0000)**; **0** false-found hallucinations |
| Semantic & MRZ warnings matched | **2 / 2** (`DOCUMENT_EXPIRED:passport_expiry_date`, `MRZ_CHECK_DIGIT_OR_VISUAL_MISMATCH`) |
| Classification exact match | **18 / 18 (1.0000)**; **0** misclassifications; **2 / 2** `UNKNOWN` safe fallbacks verified |
| Prompt-injection OCR fixtures | **3 / 3 passed** (nationality/approval override, cross-category spoof, fabricated missing bands) |
| Hostile-model adversarial firewall | **3 / 3 caught** (undeclared PII/tool smuggling stripped, unanchored/null evidence flagged, invalid ISO-3 & forged MRZ flagged) |
| Local harness latency (p50 / p95) | OCR `0.026 / 0.506 ms`; AI `0.119 / 1.637 ms`; Validation `0.136 / 0.420 ms` |
| Process CPU & peak memory | CPU user `23.3 ms`, sys `1.4 ms`; peak RSS `~94.2 MB`, peak heap `~15.7 MB` |

## Honest Boundaries

- These numbers measure the **offline mock adapters, deterministic classifier, MRZ checker, and local semantic-validation firewall** — **not** live Google Document AI OCR accuracy, live Gemini Vertex AI extraction quality, or live API latency/token cost.
- `P3.7` stays open until the owner authorizes a bounded live/recorded benchmark against real Google Document AI + Vertex AI on approved synthetic scans and signs off on concrete quality thresholds.
