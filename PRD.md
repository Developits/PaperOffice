# PRD — WhatsApp Student Document Assistant

**Version:** 3.0 | **Date:** 2026-11-18 (updated 2026-11-21) | **Status:** full build authorized; operating in Bangladesh (P0.2/P0.3 waived by owner)

## 1. Product objective

Automate student onboarding and document collection inside WhatsApp for a student consultancy. Applicants can send documents one at a time over multiple days, confirm extracted information, and receive an up-to-date list of missing documents. Staff manage verified student files in Google Drive and student records in Google Sheets.

This specification supersedes the earlier web upload form, the all-documents-at-once submission and final-only Drive/Sheets storage. **There is no student-facing upload website in the requested MVP.** Direct WhatsApp attachments and in-chat verification are the desired product experience, subject to the production policy gate below.

## 2. Decisions and scope

| Decision | Specification |
|---|---|
| Channel | Self-hosted **OpenWA** WhatsApp gateway (`WHATSAPP_PROVIDER=openwa`, `POST /webhooks/openwa`; owner decision 2026-11-22 accepting unofficial WhatsApp Web/Baileys ban risk; Gupshup and Meta Cloud API remain optional fallbacks) |
| Collection | Sequential conversation; passport first; remaining documents in any order |
| Persistence | PostgreSQL; encrypted private temporary VPS files |
| Extraction | Google Document AI Enterprise OCR, then Gemini Flash on Vertex AI |
| Saving | Only after student confirms each document; confirmed passport + administrator owner approval start permanent record |
| Identity | Passport number is unique business ID; immutable UUID is internal key |
| Drive | Owner / Current country / Confirmed full name |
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

1. On a new student's message, identify the bot, give the privacy notice and ask for acknowledgement. In English ask degree (Bachelor/Master), inside/outside Italy, current country (Italy fixed if inside), and visa category. Generate checklist. Existing authorized applications resume their stored state; do not repeat onboarding or make new records. Staff handles unknown branches without waiving requirements.
2. Show required and optional checklist, request passport first. If other attachments arrive before passport or while paused, stage them privately in a bounded queue, but do not process into permanent records. Sensitive-media intake remains subject to the production gate. All messages up to passport confirmation are English.
3. OCR + Gemini extract passport data. Present evidence-backed review in English, permit edits and re-confirm exact revision. Validate MRZ, identity and nationality; do not infer nationality from passport issuing country alone. Confirmed nationality `BGD` selects Bangla for subsequent student replies; otherwise English. If identity/nationality unclear, resolve before moving ahead.
4. On passport confirmation reserve or match the unique passport student identity. **Immediately create an administrator-assignment request and enqueue a WhatsApp notification to authorized admin. Enter `AWAITING_OWNER_APPROVAL` in the same durable transition.** Admin sees minimized student summary (confirmed name, nationality, degree, country, visa status, masked passport, opaque case ID) and chooses `Mukter` or `Own`. Do not send full sensitive identifiers, raw documents or unrelated third-party information. Neither student nor AI chooses owner.
5. **Until admin approves: no outbound student messages at all (including ACKs, STATUS, reminders or queued confirmations), no permanent Drive/Sheets mutation, and no next-document extraction.** Inbound messages/files may be securely recorded and staged for later; STOP/withdrawal is honored silently. Do not discard early attachments merely because of the pause. Admin may be notified of operational exceptions via approved channels. Reject unauthorized, stale, duplicate or wrong-case approval; no timeout auto-assignment. When admin approves, save approved owner, then create/reuse folder and save confirmed passport, and create/reuse the one Sheets row. Resume student messages only after owner approved and passport sync verified. If passport staging expires during admin wait, preserve the silent gate and minimal assignment metadata. Admin may still assign owner to the verified identity after checking the active case; then permit a fresh passport request in recovery state. Require a fresh passport and confirmation before sync; if identity changes, invalidate assignment and request admin approval again. Never save expired staging. Existing verified records retain their approved owner and resume after authorized matching; if no approved owner exists, use the gate (no duplicate row). For a newly initiated case matching existing passport, staff must authorize linkage before revealing data. Proposed interpretation: returning already-authorized students with a saved passport do not require a fresh passport or admin assignment on each message.
6. After passport sync and owner approval, in the selected language collect preferred mobile number, personal email and present address; confirm each or as a grouped revision, sync to same row. Allow attachments while questions are pending; ask one student-facing action at a time. These three fields are required before completion (implementation assumption consistent with requested collection). Compute estimated Codice Fiscale when valid inputs available; mark `ESTIMATED_UNVERIFIED`, never present as official; missing inputs leave blank with a reason, no inference or invented birthplace/code. This estimate is not a completion blocker unless subsequently designated required.
7. Process queued documents any order after the passport gate. Secure intake and classify; OCR/extract necessary data; file-only documents still require type confirmation. Use bounded parallel extraction if benchmarked; one open review per conversation. Student edits then confirms exact revision; deferred items persist for later and other ready jobs continue. Significant name/GPA conflicts require staff review plus student confirmation of selected value; missing/null values never silently overwrite confirmed fields.
8. After each document confirmation, upload renamed file under Owner/Country/Confirmed Full Name; update the same Sheets row and verify both. Replacements require explicit confirmation, preserve previous binary in archive/versioned location, count only active version after successful replacement. No new row. Save confirmation receipt, then release next review. Do not count a queued, unconfirmed, partial or failed file as saved.
9. After current upload burst drains (no remaining immediately actionable job; deferred/staff-blocked items listed separately), send a single missing mandatory/optional list; one-file upload is a batch of one. Students can return after days, receive same loop, and never redo saved files. If all mandatory categories and required fields are verified and synchronized, mark COMPLETE, send completion once for that checklist revision, and still accept optional files on same row. No extra final Submit needed.
10. Every 3 days of inactivity send a consolidated reminder only if contact opted in, application incomplete, not paused/gated, template approved and policy permits. STOP cancels future reminders. Seven-day abandoned temporary-file expiry applies independently of permanent record; expired pending parts need re-upload, never erase saved progress.

### Owner approval example

Student: `Confirm passport P001` (English). Admin: `New student A7F2 — Example Student; Bangladesh; Master's; Italy; family visa; Passport ••••4567. Choose owner: Mukter / Own.` Student receives nothing during the waiting period. Admin replies with case-bound approval. Once passport Drive/Sheets sync is verified, bot sends the success and contact question in Bangla for a Bangladeshi national, English otherwise. A duplicate admin response is a no-op. If notification falls outside the admin's service window use an approved minimal template or operational alert, never bypass the gate.

### Conversation commands

`START`, `CONTINUE`, `STATUS`, `MISSING`, `HELP`, `STOP`, `RESUME` (staff takeover requires explicit release), and document-specific `CONFIRM <code>` / `EDIT <code>` where interactive messages are unavailable. `STOP` cancels proactive reminders; deletion is a separate staff/privacy request. Localize labels; stable IDs remain language independent.

## 5. Document requirement matrix

The common list is required for both degrees. CV is mandatory because it was not included among the five explicitly optional common documents.

| Key | Common document | Mandatory | Multi-file / parts |
|---|---|---|---|
| PASSPORT | Passport | Yes, first | Bio page; additional pages if required information absent |
| HSC_CERT | HSC certificate | Yes | Multi-page |
| HSC_TRANSCRIPT | HSC transcript | Yes | Multi-page |
| SSC_CERT | SSC certificate | Yes | Multi-page |
| SSC_TRANSCRIPT | SSC transcript | Yes | Multi-page |
| FATHER_NID | Father NID | Yes | Both front and back required |
| MOTHER_NID | Mother NID | Yes | Both front and back required |
| OWN_PICTURE | Own picture | Yes | One current image |
| CV | CV | Yes | Multi-page |
| IELTS_LANGUAGE | IELTS / language certificate | No | Multiple certificates if needed |
| MOI | Medium of instruction | No | Multiple if needed |
| RECOMMENDATION | Recommendation letter(s) | No | Multiple |
| AWARDS | Awards | No | Multiple |
| JOB_EXPERIENCE | Job experience | No | Multiple |

| Condition | Additional mandatory categories |
|---|---|
| Bachelor | `HSC_APOSTILLE`, `SSC_APOSTILLE` |
| Master | `BACHELOR_TRANSCRIPT`, `BACHELOR_CERT`, `BACHELOR_APOSTILLE` |
| Italy + family visa | `APPLICANT_TRC`, `APPLICANT_VISA`, `PARENTS_TRC`, `HOUSE_CONTRACT` |
| Italy + asylum seeker | `APPLICANT_TRC`, `APPLICANT_VISA`, `ASYLUM_APPLICATION` (asylum-seeking proof/papers) |
| Outside Italy | `APPLICANT_TRC` (residence card issued by country where student lives), `APPLICANT_VISA` |

Mandatory category counts including passport: Bachelor/family 15; Bachelor/asylum 14; Bachelor/outside 13; Master/family 16; Master/asylum 15; Master/outside 14. Each case also has five optional categories. Count categories, not physical files. A document category may be partially fulfilled, e.g. only one NID side. A combined scan may satisfy several slots only after classification and explicit confirmation of each slot; never count the same file twice merely because its filename is ambiguous.

Unspecified visa types, applicants without issued visa/TRC, single parent, missing NID, non-Bangladesh education equivalents, provisional certificates or pending apostilles: route to staff. Applicant Visa remains strictly mandatory for asylum seekers; asylum paper does not replace it. Both father and mother NID are mandatory, both sides of each required; no exemption or alternative identity document for either. Parents TRC requires both parents where applicable; staff records applicability of each parent with reason, never assumes non-applicability. Other exceptions are not enabled by default; only a future explicit business rule can permit one. `EXEMPT` cannot satisfy completion for any current mandatory category. If degree/visa/location changes, regenerate requirements under a new revision, retain previous confirmed evidence, request new missing items and review previously stored data; never silently delete permanent files.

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

- AC01 New user completes filters; all six combinations yield correct checklist counts. Unknown cases go to staff.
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
