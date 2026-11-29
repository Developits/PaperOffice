# Bounded Native Scanner Implementation Plan

**Goal:** Bound the native acceptance gate for synthetic media without enabling intake in the live messaging pilot.

**Architecture:** Keep the existing stageMedia → FileScanner production boundary. Enforce byte and scratch-space admission before plaintext scratch writes; validate PDFs with qpdf and obtain parsed page counts rather than trusting the existing regex preflight. Pass configured byte/page limits from runtime construction.

**Tech Stack:** TypeScript, Vitest, ClamAV 1.5.4, qpdf 12.3.2.

**Spec:** PRD.md §8; ARCHITECTURE.md §4 and §11; docs/DEVELOPMENT_ROADMAP.md §2; TASKS.md §11.10.

## Global Constraints
- Synthetic files only; no deployment/restarts, credentials, paid extraction, Google writes or public routes.
- Preserve existing dirty changes and TASKS.md §11.10.
- Keep LIVE_MESSAGING_ONLY=true and DIRECT_SENSITIVE_MEDIA_ENABLED=false in the existing pilot.
- No commits or pushes.

## Review Focus
- Compressed PDF page objects defeat lexical page counting: enforce parsed count.
- Scanner or validator missing: never accept.
- Insufficient scratch capacity or oversize input: reject before scanner/write.
- Empty-password encrypted PDF: never accept even if qpdf can open it.
- Concurrent scans: bounded per scanner instance; cleanup on every terminal result.

## Task 1: Native acceptance boundary
- [x] Add one failing regression at a time to tests/unit/native-scanner.test.ts and tests/native/scanner.test.ts; execute before implementation.
- [x] Add minimal limits and parsed PDF validation to src/security/scanner.ts; wire limits in src/runtime/providers.ts.
- [x] Exercise harmless valid PDF/PNG, malformed/encrypted/compressed over-page PDF, EICAR, missing scanner/validator, timeout, scratch admission and cleanup using isolated tools.
- [x] Run typecheck, lint, build, unit and relevant integration suites without live credentials; record exact results and any blockers in docs/BOUNDED_NATIVE_SCANNER_EVIDENCE.md.
- [x] Add only exact verified scope to TASKS.md, leaving broader P2.6/P6.4/P6.8 open.

Execution is native in this delegated session under the user's explicit start-and-finish authorization. External parent review remains required before deployment. Scanner packaging, streaming download admission, encrypted staging quotas and cross-process scan concurrency are not completion claims of this slice.
