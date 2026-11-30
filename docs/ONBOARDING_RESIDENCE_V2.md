# Residence-aware passport-first onboarding v2

## Implemented contract

The current PRD is authoritative. New acknowledged applications use v2; existing persisted applications retain v1 without a bulk migration. No reference question is introduced.

1. Welcome/privacy and explicit sensitive-media consent, then passport upload/extraction/review/correction/confirmation in English.
2. Durable silent Own/Mukter administrator gate. No student replies, reminders, permanent Google effects or next-document extraction while awaiting assignment. Confirmed BGD nationality still selects Bangla; residence never selects language.
3. Approved students confirm current residence, then desired Bachelor/Master degree with fresh review codes. Only then queue first passport save/row creation.
4. New folders use Owner / Country / Bachelor or Master / Student. REST adapter supports four-part keys; existing three-part keys and authorized durable folder receipts are reused, not moved after filter changes.
5. After passport sync, Italy-only visa category/review; then separately confirmed email, mobile, address, multiple/undecided program, university and city. Returning v2 users revise the same fields with fresh confirmation codes, never automatic contact overwrites. CF remains a nonblocking unverified estimate or blank with reason; missing sex is not invented.
6. Parents applicability for Italy student/family: BOTH, FATHER, MOTHER or NEITHER. Neither/unresolved remains blocked for staff, not exempt. Italy work requires an applicant-specific staff-defined sponsor set; no AI-guessed list. Admin notifications and audit events record unresolved staff requirements. STATUS shows the applicable parent/sponsor parts.
7. Personalized checklist, then queued/existing collection. Common eight mandatory categories are passport, picture, 12th Grade certificate/transcript/apostille and 10th Grade certificate/transcript/apostille. Master adds bachelor certificate/transcript/syllabus, not bachelor apostille. Eight common optional categories are father/mother NIDs, recommendations, experience, awards, CV, language and MOI. Bangladesh has no residence extras; other branches match PRD.

Single required parts are checked just as strictly as multipart requirements. A wrong-parent upload cannot satisfy a single-parent permit requirement. `STAFF_REVIEW_PENDING` and `STAFF_DEFINED_PENDING` cannot be satisfied by any uploaded part. Missing route/checklist questions block completion and recovered non-passport extraction. Expiry before approval or during route questions requires a fresh passport without bypassing route confirmation; approved recovery request/extraction/review is allowed while the original waiting-owner silent gate remains enforced.

## Staff operation

Existing protected CLI (not executed on live data):

```
npm run admin:cli -- set-sponsor-parts <applicationId> <PART_A,PART_B> <REASON_CODE>
```

The nonempty set is explicitly applicant-specific, validates identifiers/reason, updates the active requirement and durable application/audit metadata transactionally. The student can identify each part with `TYPE SPONSOR_DOCUMENTS <PART_CODE>`; undefined/sentinel codes are rejected. Staff must actually decide the set; none is supplied by this implementation. Existing protected `set-parent-trc` operation remains available for reviewed single-parent corrections. Neither-parent cases remain staff-blocked; this change does not invent a legal substitute or exemption.

## Migration / compatibility

`migrations/0010_onboarding_residence.sql` is additive: `onboarding_version` default 1, pending review JSONB, explicit parents applicability, sponsor parts and extended Italy student/work visa constraint. New privacy acknowledgements select v2. No pilot/production migration was applied. Existing application checklists, IDs, passport uniqueness, ownership/row receipts, security gates, binary archives and v1 compatibility paths remain; v2 filter changes retain common saved evidence and do not blindly retain parents/sponsor SAVED state across applicability changes.

Stable HSC/SSC IDs and legacy Sheet headers are retained while student reviews, filenames and missing-list labels use 12th/10th Grade. New projection columns are appended, not inserted into old column positions: Desired Program, Desired University, Desired City, Bachelor Syllabus URL, Sponsor Documents URL(s). New file categories have explicit file-only schema/minimization rules.

## Supplied new destinations — documented, not activated

Owner-provided new Own/Mukter workbook IDs are recorded outside the repository in the private handoff `/home/ubuntu/.hermes/cache/scratch/po-onboarding-destinations-private.json` (mode 0600) and private procedural memory, not public config. Both supplied workbooks have **Information gid 0** and **File check gid 607255483**. The parent/user reports read-only verification of six rows against the rules; this implementation did not repeat a live read and performed no Google write.

The new supplied IDs supersede earlier candidate destinations for future explicit mapping review, not existing persisted receipts. No runtime/environment file, source adapter or production writer was connected or changed. The existing owner-sheet adapter routes an explicitly configured spreadsheet and tab; merely knowing two tab gids does not implement a safe two-tab column mapping or authorize moving existing rows. Before separately authorized activation, review exact Information/File check column mapping, preserve existing authorized receipts, migration/adoption policy, permissions and target readback. Do not point the generic writer blindly at these workbooks.

## Executed evidence

All TypeScript/REST/PostgreSQL tests use the existing read-only-source, synthetic-env, network-isolated disposable harness. No second sandbox, live/paid provider call, real WhatsApp send, pilot DB, restart, deployment, commit or push.

Full command:

```
python3 deploy/native-scanner/verify-checks.py
```

Evidence log: `/home/ubuntu/.hermes/cache/scratch/po-onboarding-full-final.log`. Preserved verified copy: `/home/ubuntu/.hermes/cache/scratch/po-onboarding-full-verified-20261130T085855.log`, SHA-256 `b90c5a2f6d9e8db292c2c37524274971edc60389b647950126e695379619f1c3`. Full harness: typecheck, lint, scratch build, **260 unit / 191 integration / 2 e2e passed**, exit 0. Pre-existing passing retired transport fixture stderr `TypeError: pool.query is not a function` remains visible; it is not a new failure or suppressed result.

Observed behavioral RED→GREEN logs are under `/home/ubuntu/.hermes/cache/scratch/po-onboarding-<slice>-{red,green}.log`: checklist, passport, routing, sync, details, revisions, folders, mapping, applicability, staff, sponsor-parts, completion, collection, ack-replay, labels, filter-revision, recovered-extraction, recovery, recovery-extract, recovery-send, recovery-review, staff-notification, contact-edit, route-expiry, exact-parts, folder-receipt, parts-status and cf. A preliminary focused run using Vite's default config loader hit the read-only mount; rerunning with the harness's established `--configLoader native --cache=false` produced the actual behavioral REDs. Earlier partial/full-failure logs are historical, not passes.

Main regression files: `onboarding-v2.test.ts` (real-handler approval/route/sync/details/preferences/parents/recovery/revisions), `full-pipeline.test.ts` (normal synthetic media → production worker/extraction → actual review/edit/confirmation → admin → route → same-row sync → queued 12th Grade document), `residence-checklist.test.ts` (exact all-branch rules for both degrees), `staff-sponsor.test.ts` (definition/type/status), `phase5-sync.test.ts` (exact parts and legacy receipts), and `providers-rest.test.ts` (real loopback REST hierarchy).

## Remaining acceptance boundary

No deployment, live migration, production Google writer/two-tab schema activation or real-provider/real-WhatsApp acceptance is claimed. Staff must decide each actual work applicant's sponsor set and resolve neither-parent applicability; those are intentional business blockers, not automatically completed cases. Existing release/native/provider/legacy-adoption gates remain open. No dashboard was built or approved.
