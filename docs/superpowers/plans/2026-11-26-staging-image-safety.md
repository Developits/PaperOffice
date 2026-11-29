# Persistent staging and isolated image safety Implementation Plan

**Goal:** Bound intake storage across worker restarts/processes and validate PNG/JPEG decoding outside application credentials.
**Architecture:** PostgreSQL durable worst-case reservations before provider access; serialize admission and finalization with advisory transaction locks. Charge ciphertext overhead and count pending reservations until idempotent reconciliation deletes unreferenced objects. Image decoding belongs exclusively in the no-network validator container, with explicit format, dimension, pixel, frame, decoded-budget and OS resource bounds.
**Tech Stack:** TypeScript, PostgreSQL, Docker, Python/Pillow installed locally (offline packaging only).
**Spec:** PRD.md §4/§8; ARCHITECTURE.md §4/§11; DATABASE.md §5; user STEP TWO authorization.

## Global Constraints
- Preserve all preexisting dirty changes; no commit/push or live-pilot changes.
- Preserve scanner signatures/download guards and unchanged native memory admission floor.
- No paid OCR/AI, Google writes, real student data, host-service changes or media rollout.
- P2.6/P6.4/P6.8 remain open.

## Review Focus
- Concurrent and restarted workers must not oversubscribe reservations.
- Crash before/after encrypted write must remain charged until cleanup; referenced bytes must survive.
- Deletion followed by database failure must be safely repeatable.
- Malformed and huge images fail before decode; decoded-memory claims require actual restricted decoding.
- Valid PNG/JPEG must pass the actual ordinary worker path without extraction or permanent writes.

## Tasks
- [x] Write reservation race/restart/recovery regression; run RED; implement durable quota repository and migration; run GREEN.
- [x] Wire admission before download and fenced finalization into production intake; wire scheduled reconciliation; test failures/release.
- [x] Write isolated image fixtures and observe RED; implement bounded decoder and explicit offline packaging; run GREEN in restricted sandbox.
- [x] Run isolated typecheck/lint/build/unit/integration/e2e; rebuild worker and exercise actual-worker image cases.
- [x] Inventory memory; attempt full native only above unchanged floor, otherwise document limited image-only topology and blocker.
- [x] Record exact evidence, remaining gates and cleanup invariants in TASKS and runbook.
