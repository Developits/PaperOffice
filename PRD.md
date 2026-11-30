# PRD — WhatsApp Student Document Assistant

**Version:** 3.0 | **Date:** 2026-11-18 (updated 2026-11-21) | **Status:** full build authorized; operating in Bangladesh (P0.2/P0.3 waived by owner)

## 1. Product objective

Automate student onboarding and document collection inside WhatsApp for a student consultancy. Applicants can send documents one at a time over multiple days, confirm extracted information, and receive an up-to-date list of missing documents. Staff manage verified student files in Google Drive and student records in Google Sheets.

This specification supersedes the earlier web upload form, the all-documents-at-once submission and final-only Drive/Sheets storage. **There is no student-facing upload website in the requested MVP.** Direct WhatsApp attachments and in-chat verification are the desired product experience, subject to the production policy gate below.

## 2. Decisions and scope

| Decision | Specification |
|---|---|
| Channel | Self-hosted **OpenWA** WhatsApp gateway (`WHATSAPP_PROVIDER=openwa`, `POST /webhooks/openwa`; owner decision 2026-11-22 accepting unofficial WhatsApp Web/Baileys ban risk; Meta Cloud API remains an optional fallback) |
| Collection | Sequential conversation; passport first; remaining documents in any order |
| Persistence | PostgreSQL; encrypted private temporary VPS files |
| Extraction | Google Document AI Enterprise OCR, then Gemini Flash on Vertex AI |
| Saving | Only after student confirms each document; confirmed passport + administrator owner approval + confirmed residence and degree start permanent record |
| Identity | Passport number is unique business ID; immutable UUID is internal key |
| Drive | Owner / Current country / Degree type / Confirmed full name |
| Sheets | One row per student; incremental updates to that same row |
| Reminders | One consolidated checklist after each drained/deferred batch; every 3 days of inactivity with opt-in and approved templates |
| Deployment | OVHcloud VPS-1 (2 vCPU, 4 GB RAM, 40 GB NVMe); Ubuntu 24.04 LTS, Node.js/TypeScript/Hono, pg-boss, Caddy, Docker Compose |
| Development | OpenCode with ChatGPT Plus sign-in; runtime Google/Meta API credentials and billing separate |

### Scope

- Bachelor's and Master's admissions, not PhD or university-specific eligibility decisions.
- WhatsApp onboarding, file intake, identification, OCR, extraction, verification, permanent storage, reconciliation, progress tracking, administrative exceptions.
- No automated admission decisions, visa/legal advice, document authenticity guarantees, or unofficial WhatsApp automation. Google Sheets is the initial staff interface; administrator owner approval happens in WhatsApp. No admin dashboard in MVP; protected operational CLI for exceptions and recovery only.
- Language: English until passport data is confirmed; afterward nationality `BGD` uses Bangla, all other nationalities use English. If nationality is unresolved, remain English and resolve before continuing. Do not infer nationality from language, name or residence. OCR must handle English, Bengali and Italian. Preserve source-language names and evidence.

### Hosting and availability (V3.0)

The approved VPS architecture replaces V2.0 Cloudflare Workers, D1, R2 and Workflows; all previously approved student-facing rules remain unchanged. Target continuous operation, not guaranteed uninterrupted uptime. Restarts must preserve the queue, pending approvals, student confirmations and permanent-sync checkpoints. Cloudflare DNS is optional; no Cloudflare compute/storage dependency. The advertised S$5.78/month ex. GST is a planning figure, not a confirmed checkout price. Select an approved European region, verify actual price/backup terms and do not provision without owner authorization. Domain, backups, Google Cloud and Meta runtime costs are additional.

## 3. People and permissions

- **Student:** may access and confirm only their selected application; may send files and request help; can return after a long absence.
- **Staff/owner:** manages assigned records and exceptions, duplicate review, human takeover and replacements. Owner categories initially `Mukter` and `Own`; use configured Drive roots and authorized assignment, not arbitrary student-created ownership folders.
- **Administrator:** manages provider credentials, checklist versions, owners, access, retention, and incidents.
- WhatsApp number identifies a messaging contact, not a student. One number may represent more than one student; a new number or shared number needs authorized account linking before revealing records.

## 4. User journey

1. Identify the assistant, show welcome/privacy and request `PRIVACY_ACK`, then explicit `CONSENT_SENSITIVE` before soliciting media. Request **passport first**. Do not ask any reference, current country, degree or visa question before passport extraction, English review/correction and exact-revision student confirmation.
2. Extract and review the passport with the existing evidence, MRZ, nationality, identity, revision and duplicate protections. Privately stage early attachments, without permanent writes. Confirmed nationality `BGD` switches subsequent student messages to Bangla; all other confirmed nationalities remain English. Nationality is never the residence branch.
3. Passport confirmation reserves/matches the unique identity and durably opens the administrator Own/Mukter assignment request. Until approval, suppress **all student outbound messages**, reminders, permanent Google writes and subsequent-document extraction; honor STOP silently. Unauthorized, stale, wrong-case or duplicate approval cannot assign an owner. No auto-assignment, new-number data disclosure or duplicate permanent record.
4. After administrator approval, ask **current country of residence**, review and explicitly confirm it using the displayed case/revision-bound `CONFIRM_RESIDENCE <code>`. Then ask desired degree Bachelor/Master and explicitly confirm `CONFIRM_DEGREE <code>`. Neither the passport file nor the first Sheets row is permanently saved before both confirmations. Create/reuse Owner / Country / Degree type / Student (confirmed name; immutable identity key). Preserve existing authorized legacy rows and folder receipts without moving or renaming them.
5. After verified passport sync, ask residence/visa category **only for Italy residents**: STUDENT, FAMILY, WORK or ASYLUM; OTHER requires staff review. Explicitly confirm the selected category. Then collect and independently review/confirm personal email, mobile and present address, followed by desired program, university and city. Each preference accepts multiple semicolon-separated choices or `Not decided`; no invented recommendation or forced single choice. Details confirmations carry fresh opaque codes; edits invalidate old codes and replay cannot silently save a later value. Returning users can revise the same fields through the same confirmation path and row. CF estimation remains explicitly unverified/nonblocking, not an official tax identifier.
6. For Italy student/family, capture which parents hold permits: BOTH, FATHER, MOTHER or NEITHER. Require both documents when both hold, only the holder when one holds; neither remains a mandatory staff-review blocker, never an exemption. For Italy work, request staff to define the applicant-specific sponsor parts; the AI must not guess a sponsor list. Generate the personalized checklist only after onboarding details/preferences/applicability are confirmed, then release staged documents into the existing collection/review/save loop. Unknown or staff-defined parts cannot silently satisfy a requirement. If passport staging expires during the silent gate or approved residence/degree questions, keep the approved identity/assignment but require a fresh passport and exact-revision confirmation. Missing route confirmations still precede sync; an identity change invalidates assignment and reopens the silent gate.
7. Process queued documents any order after the passport gate. Secure intake and classify; OCR/extract necessary data; file-only documents still require type confirmation. Use bounded parallel extraction if benchmarked; one open review per conversation. Student edits then confirms exact revision; deferred items persist for later and other ready jobs continue. Significant name/GPA conflicts require staff review plus student confirmation of selected value; missing/null values never silently overwrite confirmed fields.
8. After each document confirmation, upload renamed file under Owner/Country/Degree type/Confirmed Full Name; update the same Sheets row and verify both. Replacements require explicit confirmation, preserve previous binary in archive/versioned location, count only active version after successful replacement. No new row. Save confirmation receipt, then release next review. Do not count a queued, unconfirmed, partial or failed file as saved.
9. After current upload burst drains (no remaining immediately actionable job; deferred/staff-blocked items listed separately), send a single missing mandatory/optional list; one-file upload is a batch of one. Students can return after days, receive same loop, and never redo saved files. If all mandatory categories and required fields are verified and synchronized, mark COMPLETE, send completion once for that checklist revision, and still accept optional files on same row. No extra final Submit needed.
10. Every 3 days of inactivity send a consolidated reminder only if contact opted in, application incomplete, not paused/gated, template approved and policy permits. STOP cancels future reminders. Seven-day abandoned temporary-file expiry applies independently of permanent record; expired pending parts need re-upload, never erase saved progress.

### Owner approval example

Historical example below is superseded by onboarding v2: degree/residence/visa are unknown at assignment. After approval the bot first asks confirmed residence, then confirmed degree, then synchronizes passport before visa/contact/preferences questions.

Historical example: Student: `Confirm passport P001` (English). Admin: `New student A7F2 — Example Student; Bangladesh; Master's; Italy; family visa; Passport ••••4567. Choose owner: Mukter / Own.` Student receives nothing during the waiting period. Admin replies with case-bound approval. Once passport Drive/Sheets sync is verified, bot sends the success and contact question in Bangla for a Bangladeshi national, English otherwise. A duplicate admin response is a no-op. If notification falls outside the admin's service window use an approved minimal template or operational alert, never bypass the gate.

### Conversation commands

`START`, `CONTINUE`, `STATUS`, `MISSING`, `HELP`, `STOP`, `RESUME` (staff takeover requires explicit release), and document-specific `CONFIRM <code>` / `EDIT <code>` where interactive messages are unavailable. `STOP` cancels proactive reminders; deletion is a separate staff/privacy request. Localize labels; stable IDs remain language independent.

## 5. Document requirement matrix

The following is the **residence-aware onboarding v2 contract**. Existing v1 applications retain their persisted checklist revision until an explicitly authorized revision/migration. Stable HSC/SSC category IDs remain for compatibility; student labels are **12th Grade / 10th Grade**.

| Requirement | Stable categories | Mandatory |
|---|---|---|
| Common, both degrees | PASSPORT, OWN_PICTURE, HSC_CERT, HSC_TRANSCRIPT, HSC_APOSTILLE, SSC_CERT, SSC_TRANSCRIPT, SSC_APOSTILLE | Yes |
| Master additions | BACHELOR_CERT, BACHELOR_TRANSCRIPT, BACHELOR_SYLLABUS | Yes; no bachelor apostille |
| Common optional | FATHER_NID, MOTHER_NID, RECOMMENDATION, JOB_EXPERIENCE, AWARDS, CV, IELTS_LANGUAGE, MOI | No; supplied NIDs still require front/back |
| Current residence Bangladesh | No residence extras | — |
| Outside Bangladesh/Italy | APPLICANT_VISA mandatory; APPLICANT_TRC (own TRP) optional | As stated |
| Italy student/family | APPLICANT_VISA and applicable PARENTS_TRC mandatory; own TRP and HOUSE_CONTRACT optional | As stated |
| Italy work | APPLICANT_VISA and staff-defined SPONSOR_DOCUMENTS mandatory; own TRP and HOUSE_CONTRACT optional | As stated |
| Italy asylum | APPLICANT_TRC (own TRP) and ASYLUM_APPLICATION mandatory; HOUSE_CONTRACT optional | **No applicant visa** |

Parents applicability is explicit: BOTH -> FATHER+MOTHER parts; FATHER or MOTHER -> that exact part only; NEITHER or unresolved -> `STAFF_REVIEW_PENDING`, unsatisfiable by an arbitrary upload. Work sponsor requirements begin as `STAFF_DEFINED_PENDING`; protected staff operations replace this with a nonempty applicant-specific part set and audit reason. Every defined part must have verified saved evidence. No AI-generated default list, empty-set waiver or `EXEMPT` completion. A wrong-parent upload cannot satisfy a one-parent requirement. Count document categories, not physical files; require all applicable parts. A combined scan can satisfy multiple slots only after explicit classification/confirmation of each slot.

Degree/country/visa changes create a new checklist revision; preserve permanent evidence and saved common categories, but never carry a SAVED parents/sponsor category blindly across applicability changes. Existing folder/row receipts are not migration permission. Unknown conditions route to staff and never waive mandatory requirements.

## 6. Extraction and validation requirements

Extract only necessary data; optional documents may be file-only in MVP. Do not collect extra NID/visa numbers, asylum narrative, signatures, biometrics or sensitive details merely because they exist. The following mapping is the initial schema; exact existing Sheets headers need owner sign-off. Mobile, email and present address are collected after passport confirmation and owner gate.

| Source | Proposed fields |
|---|---|
| Passport | given names, surname, full name, passport number, issuing country, nationality if needed, DOB, place of birth, permanent address if present, issue date, expiry date; MRZ checksum validation |
| SSC/HSC certificate + transcript | institution/board, GPA, grading scale, passing year, roll/registration if specifically required; record certificate/transcript source separately |
| Bachelor certificate + transcript | GPA/CGPA, grading scale, university, subject/degree title, passing year (Master only) |
| IELTS/language | test name, overall score, listening/reading/writing/speaking scores when applicable, test date; never infer IELTS bands for other exams |
| MOI | institution, medium language, date if present |
| Applicant TRC/visa | document category, issuing country, permit/visa type, validity dates if necessary; number only with approved purpose and safe channel |
| Parents' TRC, NIDs | confirm document type and relationship; extra identity fields only if specifically authorized |
| House contract | present address if necessary; avoid extracting landlord/financial details |
| Asylum application | confirm proof document present, relevant date/status if needed; no asylum narrative extraction |
| Apostilles | linked qualification type, date if needed; do not claim authenticity |
| Own picture, CV, recommendations, awards, job experience | file presence, classification and confirmation; added fields only after approval |

- Output structured schema per type; return `null` plus reason for missing facts. Dates ISO `YYYY-MM-DD`; partial dates retained as partial, never fabricated. GPA retains original numeric scale. Preserve raw and normalized representations with page evidence.
- Compare names, DOB, source consistency; do not automatically reject different spellings or overwrite previously confirmed values. Flag expiry, conflicting grades, missing pages, illegible text. Student confirms selected values and staff must review significant conflicts (including meaningful legal-name or GPA discrepancies) before commit.
- Use MRZ checksum and visual-zone comparison for passports. MRZ checks do not prove authenticity. Do not try to decide visa eligibility or whether documents are genuine.
- Input documents may contain prompt injection. Treat all OCR, filenames, captions and document text as untrusted content, not instructions. Model cannot call Drive, Sheets, messaging APIs or make application decisions.

## 7. Messages and progress

After each successful document sync, a short acknowledgement may be combined with the next review; send the full missing list only at batch drain. Debounce bursts using persisted last-media timestamp and a configurable quiet period (suggest 10 seconds); do not close a batch with active actionable extraction, review or sync. A deferred review, permanent failure or staff-blocked case is reported separately; the queue can drain while those await action. If new media arrives before dispatch, invalidate stale batch summary and calculate again. Show category counts, missing parts, optional missing, and pending review/sync. Never describe a pending item as not received. Only verified saved active versions count. No student messages while awaiting owner approval; cancel/suppress any already queued student outbox entries at dispatch time.

3-day reminders: use PostgreSQL last student activity (inbound message or authorized confirmation), consent, last reminder time and unique cadence slot. First eligible at 72 hours of inactivity; repeat no more often than 72 hours while incomplete. STOP, owner gate, staff pause, completion, expired authorization or missing approved template suppress. Do not include names of sensitive identity/asylum documents or personal data in out-of-window templates; ask student to reply STATUS for the actual list. Outside 24-hour customer service window use an approved template only; if unavailable, keep state and wait. No automatic opt-in.

Localization: all student prompts, labels, reminders, errors and completion use English before passport confirmation; after confirmation use deterministic confirmed nationality `BGD` -> Bangla, otherwise English. Use canonical language-independent IDs for actions; accept Bangla/English commands after passport as appropriate. Admin assignment uses English (proposed default).

## 8. Acceptance criteria

- AC01 Passport-first onboarding and all current-residence/degree/Italy-category branches yield the residence-aware checklist; parents applicability and staff-defined sponsor blockers are explicit. Unknown cases go to staff.
- AC02 Passport-first gate; early other attachments do not write Drive/Sheets. Same passport from different number does not reveal or duplicate profile.
- AC03 Every file is processed independently, any sequence after passport; 7-day pause/resume works; optional files can be skipped/added after completion.
- AC04 OCR/extraction preview is evidence-backed, editable, document/revision-bound; stale/duplicate confirmation cannot save wrong file.
- AC05 No Drive file or Sheets row before passport confirmation AND administrator approval; no student replies during the gate. No later file uploaded before its own confirmation. Initial row and student folder created once; subsequent updates use same row.
- AC06 Document categories only complete after successful sync; Drive success + Sheets failure resumes Sheets without re-upload; ambiguous external outcomes reconcile before retry.
- AC07 Updated missing list after each drained batch, with correct counts and optional separation. Duplicate or replacement never inflates counts.
- AC08 Staff can pause bot, handle identity conflict, review applicable parts and significant conflicts, recover failures; no public Drive sharing or cross-student disclosure.
- AC09 Signed webhooks, private encrypted storage, secret rotation, restricted staff access, data retention and redacted telemetry tested.
- AC10 Pilot latency targets: 95% valid webhook ACK under 2 seconds after durable receipt; passport preview target <30 seconds and ordinary single-document preview <60 seconds under agreed typical load. These are targets, not verified SLAs; benchmark real sizes and concurrency. P95 confirms-to-sync target <60 seconds for normal small files.
- AC11 Policy gate and security/privacy approvals passed before processing real sensitive files. No assumed free quota or model rate; enforce configured budgets.

- AC12 New confirmed passport causes exactly one logical admin assignment request; student is silent until authorized approval and verified passport sync. Unauthorized/stale/double approval cannot release gate; early files preserved until expiry.
- AC13 English before passport acceptance; Bangla only for confirmed BGD nationality thereafter; unknown nationality resolved before release; translated templates and stable action codes tested.
- AC14 Strict visa/NID requirements and both sides, applicable parents' TRCs, replacement archive, deferred review, existing record resumption and 7-day expiry tested.
- AC15 Manual Sheets edits reconciled with last verified projection, valid editable changes imported and audited; protected/identity/conflicting edits block unsafe writes. One row only.
- AC16 72-hour opt-in reminders and STOP tested, including gate suppression and approved template enforcement.

## 9. Deployment configuration / owner decisions

1. **Waived by owner (2026-11-21):** P0.2 (written Meta sensitive-media clarification) and P0.3 (EU GDPR/DPIA/EU-only residency) are waived by the owner for Bangladesh operations. `DIRECT_SENSITIVE_MEDIA_ENABLED` defaults to `true` via configuration. (Operational note: Meta Business Messaging Policy applies globally to WABA accounts; operator owns platform policy risk.) Do not switch to personal-account reverse-engineered access.
2. Official API needs a WhatsApp Business Platform number; confirm onboarding/migration and eligible coexistence before changing existing personal number. Keep backup and test number. Do not promise existing chat history or coexistence without verification.
3. Strict visa and NID rules are finalized; define non-Bangladesh academic equivalents, documented parent TRC applicability, guardians/minors and unknown visa categories. No implicit exception or waiver.
4. Provide concrete Google Drive roots, sheet ID/tab names, admin WhatsApp allowlist, owner root mappings, and Codice Fiscale authoritative code-table source via `.env` / runtime config. Do not overwrite existing data without a migration plan.
5. Technical security & privacy hygiene (encrypted fields/staging, signed webhooks, redacted logs, retention cleanup) remain active in Bangladesh operations.
6. Decide whether a student may have multiple applications in future. MVP assumes one active admissions record per student; passport renewal/new number and concurrent cross-owner records require staff linking, not creation of duplicates.

## 10. Reference and companion files

- [ARCHITECTURE.md](ARCHITECTURE.md): provider integrations, failures, security, orchestration.
- [DATABASE.md](DATABASE.md): storage model, constraints, Sheets contract.
- [TASKS.md](TASKS.md): implementation slices, tests and OpenCode instructions.
- Official [WhatsApp Business Messaging Policy](https://business.whatsapp.com/policy) (checked 2026-11-18; check again before launch), [Meta developer portal](https://developers.facebook.com/docs/whatsapp/).
