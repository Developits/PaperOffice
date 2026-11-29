# Controlled live pilot setup

## Authorized scope

- Business WhatsApp: `+880******0703`.
- Developer/admin contact: `+880******1149`.
- User approved initial bot interaction restricted to the developer/admin contact only. The optional `LIVE_PILOT_WA_ALLOWLIST` gate is implemented and synthetically verified; it must be explicitly configured and reviewed before linking OpenWA (not enabled in the synthetic test `.env`).
- User approved real Google accounts, project `clever-rite-515818-b7`, and USD 5/month OCR/AI limit. A budget notification is not a hard spending cap; do not enable processing before an effective application guard and provider configuration are verified.
- User approved creating a separate demo Drive folder, Own/Mukter subfolders and two layout-only spreadsheets. No authorization to change production Drive/Sheets. Do not route writes to original IDs.
- User approved installing Docker, Caddy and malware/PDF tools on this VPS.

## Created and read-back verified demo resources

- Root: https://drive.google.com/drive/folders/19SAaC2ziJVhIF5H2krFIZeIjbBYhLgj7
- Own folder: `1KrEVix97ULfkOXMYLdGSrZx3EWNwIleH`
- Mukter folder: `1jRrU8JfJ-KNpcuzAGR_95D1YqR5LQtqn`
- Own sheet: https://docs.google.com/spreadsheets/d/1zgOWdEBl1rNBEZkIiB-Uo3ucNz2RpfJrRJqAzEi8V04/edit
- Mukter sheet: https://docs.google.com/spreadsheets/d/1Zj5ufXee9xwSay74ruv_X9F5Dveob5kEosuiomJxjyA/edit

Copied sheet/tab names, grid sizes/frozen properties, literal row-one headers, explicit cell formatting, merges, and row/column sizes. Did not copy student values, formulas, notes, comments, sharing permissions, scripts, conditional formatting or validation rules. Exact target readback verified header values and no non-header cell values. Original Own `File check` row one has no values; no replacement headers invented. Manifest: `/home/ubuntu/paperoffice-demo-resources.json` (private).

## VPS changes and checks

Installed Docker Engine 29.1.3, Compose 2.40.3, Caddy 2.6.2, ClamAV 1.5.4 and qpdf 12.3.2 from distribution packages. Docker running. ClamAV signature databases downloaded; daemon active; harmless stream scan returned OK. Native scanner integration and container permissions still require application-level verification. Caddy now serves trusted HTTPS with a maintenance-only 503 response; no PaperOffice API or webhook endpoint is exposed. Existing development PostgreSQL remains isolated on localhost port 55439; it is not the live pilot database.

## Contact gate contract (billing deferred)

- Supply `LIVE_PILOT_WA_ALLOWLIST` identically to API, worker and scheduler in the separate pilot environment. Compose already passes its env file to all three. Configure **only the approved developer/admin contact above**, not the bot business number. `ADMIN_WA_ALLOWLIST` grants administrative privileges separately; neither grants a pilot bypass.
- Unset or exactly empty retains ordinary behavior. Nonempty values must be comma-separated E164 digit strings with an optional leading `+` (nonzero first digit, at most 15 digits). Surrounding entry whitespace is trimmed; embedded whitespace, punctuation, JIDs, empty entries, and whitespace-only configuration fail startup. Canonical stored configuration uses bare digits and deduplicates entries. This is syntax validation, not proof a number is assigned.
- The inbound handler gates before admin handling, contact/application creation, inbox persistence, jobs or media admission. Authenticated disallowed messages receive an empty HTTP 200 acknowledgement without saving sender or content; they do not receive a WhatsApp rejection reply. Only the selected provider webhook routes exist. Individual phone-keyed provider addresses accept bare digits, `+`, `@c.us` and `@s.whatsapp.net`. OpenWA pilot normalization rejects malformed/conflicting phone identities instead of stripping punctuation. A LID alone never matches; an explicit valid gateway `senderPhone` can resolve a LID. Trust still depends on the signed private gateway.
- Every outbox dispatch rechecks the decrypted actual recipient for **both** student and admin roles, all message kinds including reminders and previously queued replies. Missing/corrupt addresses never fall back to opaque contact IDs in pilot mode. Disallowed rows become `CANCELLED` with `LIVE_PILOT_BLOCKED`, not retried or auto-resumed. Queued reminder creation may still occur internally; no dispatch to an unallowed contact occurs. Worker and scheduler use the same gate.
- Queued ingest/extract recheck the originating contact before downloads or staged-byte reads. Blocked jobs return without provider calls and increment a fixed aggregate metric; document state remains available for manual recovery, not automatic replay. This is not a cancellation mechanism for already-running calls or a general Drive/Sheets authorization gate.
- Selected-provider authenticated delivery statuses reconcile only existing outbox rows whose matching contact has an allowed decrypted address. Missing/corrupt addresses and missing matches deny reconciliation without changing the row, including UNKNOWN failed receipts (no RETRY). Callback recipient identifiers are neither trusted for authorization nor retained; OpenWA/Gupshup receipts need no recipient identifier. Empty allowlist retains ordinary reconciliation. No contact creation or sends occur. Selected probes and lifecycle/ignored events retain existing acknowledgement behavior; unsigned/wrong-session events still fail verification. OpenWA unknown event names are logged as `other`; provider log metadata uses fixed categories, never arbitrary sender text or event/key names. GET OpenWA probe is public liveness only, not authorization.
- Billing is deferred. Paid OCR/AI must remain OFF; do not use mock extraction as a fallback for real documents. This contact gate does not implement a spending cap, owner-specific demo destination routing, production document-processing approval, or deploy readiness. No real numbers are embedded as defaults or test fixtures. No live `.env` was created or deployed by this change.

## Explicit messaging-only runtime (billing deferred)

Set the following identically in the separate pilot API/worker/scheduler environment (never the synthetic development `.env`):

```dotenv
LIVE_MESSAGING_ONLY=true
PROVIDER_MODE=live
SCANNER_MODE=native
DIRECT_SENSITIVE_MEDIA_ENABLED=false
# LIVE_PILOT_WA_ALLOWLIST must contain only the approved developer contact.
```

`LIVE_MESSAGING_ONLY` defaults to `false`; ordinary full-live credential requirements and mock-mode tests are unchanged. Startup rejects the mode unless all four safety requirements hold: live providers, native scanner, disabled sensitive intake, nonempty valid pilot allowlist. Configure real selected WhatsApp credentials separately. No Cloud/Workspace credentials are required or read in messaging-only mode, even if credential-file paths are populated. This is not a fake-provider fallback: WhatsApp uses the selected real transport; media, OCR, AI, Drive and Sheets ports reject every operation with `code=LIVE_MESSAGING_ONLY_DISABLED`, `retryable=false`.

The worker only permits `dispatch` jobs in this mode. Ingest, extract, sync, reconcile and unknown job kinds fail before document reads/provider access, including already queued/recovered work. The dispatcher records these jobs as `DEAD` with the fixed error code, not success/retry. Document/sync records are not marked saved and are not automatically resumed; staff must explicitly review/requeue after future processing authorization. Already-running calls from an older process are not cancelled: stop old workers before switching modes. Local storage/retention, internal scheduler sweeps and messaging remain enabled; those sweeps may create internal work, but cannot bypass the execution guard or disabled ports. The native scanner is real but document scanning is not exercised by this pilot.

This runtime switch does not provision isolation, expose routes, link a session, verify gateway protocol compatibility, approve Google mutations, impose a future paid-processing budget, or replace allowlist checks. Keep maintenance-only public ingress until deployment checks pass.

## Pending before live traffic

1. DNS `paperoffice.hermeshousing.com` resolves to VPS `192.99.168.186`. Host Caddy is running with verified trusted HTTPS and an intentional 503 maintenance response. HTTP callbacks/intake are not proxied to the application.
2. Confirm Google Cloud billing and enable Document AI/Vertex APIs; provision approved OCR processor and limited runtime identity securely. No OCR/AI charges initiated.
3. Implement and verify owner-specific destination routing, existing-layout mapping, developer-only inbound/outbound restrictions, bounded media handling and cost guard. Existing sync assumes one canonical spreadsheet; do not point it directly at the new copies yet.
4. Deploy separate persistent live-pilot DB/API/worker/scheduler and private OpenWA gateway; configure TLS before callback registration.
5. Obtain owner QR linking when infrastructure/allowlist is ready. No existing business number linked so far.
6. Ask before any further Google Drive/Sheet changes beyond the specifically authorized demo-resource creation. Original production files remain out of scope.
