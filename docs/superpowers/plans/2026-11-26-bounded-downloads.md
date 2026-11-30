# Bounded media downloads Implementation Plan

**Goal:** Enforce download admission before unbounded buffering in existing binary provider paths.
**Architecture:** Shared HTTP byte reader counts streamed chunks before collecting them; stageMedia supplies the configured ceiling. Preserve Buffer scanner/storage contracts and no persistence before validation. OpenWA Easy API media stays disabled; no invented base64 contract.
**Tech Stack:** TypeScript, fetch ReadableStream, Vitest, disposable Docker PostgreSQL/native verifier.
**Spec:** PRD.md; docs/WORKER_NATIVE_INTAKE.md; delegated STEP ONE requirements.

## Global constraints
No pilot changes/restarts, paid calls, Google writes, commit or push. Preserve dirty worktree. Persistent quotas, image defenses and streaming encryption are later steps.

## Review focus
Oversized header must cancel without reads; missing/lying headers must stop at byte ceiling; timeout must cover body and redirects; credentials must not follow redirects; rejected downloads must not create staging objects.

### Task 1: shared bounded binary download
- [x] Add failing streamed-response tests and run isolated RED.
- [x] Implement counting reader, cancellation and bounded body deadline; reject redirect credentials/protocol drift.
- [x] Pass configured limit through stageMedia to Meta/retired transport/legacy OpenWA binary adapters; keep Easy API disabled.
- [x] Run isolated GREEN and full checks; rebuild ordinary worker and exercise real worker harness.
- [x] Record exact scope/evidence and next numbered gates in TASKS/runbook. No commit.
