# Audit remediation and delivery roadmap

Baseline reviewed: `0acbc82a7c77c85ec5b2beec9ec2169e2e7cd5ed`.

PRD v3 remains the business specification. Existing checked tasks and historical test counts do not establish that every acceptance journey works. Continue in small test-first slices; use synthetic records and fake external providers. Deployment, paid provisioning, business-number changes and real student-data migration require separate authorization.

## 1. Security foundation (current slice)

- Restrict webhook routes to the configured WhatsApp provider.
- Reject missing/placeholder Meta authentication configuration.
- Enforce privacy acknowledgement and active sensitive-media consent before accepting media and before queued intake/extraction begins.
- Verify consent withdrawal and owner-gate silence through the actual handler/processor path.
- Run typecheck, lint, build, unit, integration and end-to-end suites; record actual results and limitations in TASKS.md after verification.

## 2. Safe media and deployable runtime

- Require real scanning in production, package an isolated working scanner/PDF validator, and test fail-closed behavior.
- Bound incoming webhook bodies and downloads before buffering; enforce staging quotas and disk admission checks.
- Align container secret/storage paths, permissions, Google mounts, gateway networking and Caddy environment.
- Validate clean-host deployment and readiness without real student records.

## 3. Correct student document journey

- Stage early nonpassport documents without forcing passport classification.
- Repair fresh-passport recovery, including changed-identity reapproval.
- Require explicit verified parts for both NID sides and applicable parents' TRCs.
- Persist and present extraction warnings; block unsupported/conflicting values until the specified review is complete.
- Share one pending student action across contact-field and document confirmations.

## 4. Durable processing and external effects

- Atomically claim outbound messages; recheck authorization, STOP, pause and owner gates.
- Distinguish ambiguous provider acceptance from safe retry; wire real template behavior where supported.
- Recover expired RUNNING jobs and terminate exhausted attempts with an operational recovery path.
- Fence sync checkpoints and serialize same-student projection writes.
- Exercise concurrent dispatch/sync, process death and lost-response cases.

## 5. Staff workflows and lifecycle

- Wire explicit replacements with verified archival and no premature active-version switch.
- Make reclassification, owner approval, conflict resolution and retry commands resume durable work.
- Complete authorized existing-record adoption, shared/new-number linking and reviewed profile changes.
- Fix original-file expiry, expire OCR artifacts, and define auditable erasure instead of archive-only deletion.
- Run an isolated real restore drill and reconcile permanent-provider receipts.

## 6. Acceptance and authorized pilot

Run the complete PRD acceptance matrix, including full mandatory-document completion, late optional uploads, multi-day resume, strict multipart rules, consent withdrawal and staff recovery. Use the documented PostgreSQL major before release; a passing suite on another major is supplementary evidence only. Then perform separately authorized live synthetic sandbox tests, capacity/cost measurement, pilot and deployment approval.

This roadmap is not a completion claim. Mark work verified only after actual execution.
