# Real Google DEMO acceptance — 2026-11-27

> Follow-up connected stage: [GOOGLE_CONNECTED_DEMO.md](GOOGLE_CONNECTED_DEMO.md) removes repository-seeded reviews, exercises the production Vertex adapter with an explicit all-missing synthetic HTTP response, and verifies real Google saves after student corrections. It does not claim real OCR replay: this original runner retained a hash-only OCR receipt, not the body. The historical acceptance below remains accurate for its own run.

## Delivered and verified

Real Google destinations now exist; no original student/source spreadsheet was used.

| Owner | Verified row 2 | Verified student folder |
|---|---|---|
| Own | [DEMO Sheet](https://docs.google.com/spreadsheets/d/154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI/edit#gid=0&range=A2) | [Two synthetic PDFs](https://drive.google.com/drive/folders/1Tb4vVWPFi0f0lpdvd3kxSHlpKbeojD8p) |
| Mukter | [DEMO Sheet](https://docs.google.com/spreadsheets/d/1JD1MbyQXA15lgq7S21G3dFu2YZHo494WOOlZwt_AhB8/edit#gid=0&range=A2) | [Two synthetic PDFs](https://drive.google.com/drive/folders/1TjtOn-k4ruX8aNeUVauQWPIWax7fwga8) |

For **each** owner, the existing `handleInboundMessage` completed START → privacy acknowledgement → explicit sensitive consent → Master/Italy/family onboarding. An **explicit synthetic seeded review**, not a fabricated OCR/AI response, was confirmed through the normal student handler. That transition created the real administrator assignment request and silent `AWAITING_OWNER_APPROVAL` gate; row 2 was still empty. Normal case/token-bound administrator approval assigned the selected owner. The actual durable job dispatcher → production processor → sync saga → production Drive/Sheets REST adapters saved the passport. A second seeded HSC review went through the normal confirmation handler and sync path and updated **the same row 2**.

Observed: **four SUCCEEDED sync receipts**, two student rows total (one in each separate spreadsheet), four permanent synthetic PDFs total, exact owner/country/student hierarchy. Independent Google GETs subsequently read both exact spreadsheet ranges, proved one data row each, traversed each student's folder through `ITA` to its correct new DEMO root, downloaded all four files, and compared every byte with the generated 653-byte fixture. `GOOGLE_DEMO_INDEPENDENT_READBACK.json` contains the actual hashes. No sharing/permissions were changed; existing authorized Workspace identity created private/default-visibility artifacts, not public links.

## Actual OCR is now proven, separately

After the application save acceptance, `scripts/synthetic-ocr-verify.ts --execute` used the existing production service-account loader and `DocumentAiRest` against:

`projects/clever-rite-515818-b7/locations/europe-west2/processors/6b43766029d02cb3:process`

Actual response: **HTTP 200, OCR_SUCCEEDED, one page, one paid transmission**, at 07:06:23–07:06:24 UTC. Returned text SHA-256: `0559c39ff3077556325ef34cfe60fccda53cf1c2e67f7c3ae420aa7e9028dd20`. The service-account key remained in its existing exact read-only mount; no secrets entered source, receipts or logs. Metadata-get permission failure did not prevent processing. No IAM/API/project change was required.

The earlier verification child had failed before DB initialization (missing PostgreSQL password). Its existing isolated host data/socket paths were reused with a correctly initialized, network-disabled PostgreSQL 17 container, `paperoffice-ocr-verification-ledger-fixed`; no pilot DB was touched. Before provisioning the **same existing authorization UUID**, the freshly initialized ledger showed zero runs/reservations. No replenished approval UUID was invented.

Official EUR SKU table read: <https://cloud.google.com/skus?currency=EUR&filter=Document%20AI>. OCR SKU `03C7-7B42-6CC7` lists EUR 1.34715 / 1,000 pages at its highest nonfree tier. Rather than assuming free credits or consuming another allowance, the existing guard conservatively reserved the entire already-approved **100 cents** for this one fixed-page/no-addons request. This is a reservation, **not an asserted EUR1 invoice cost**. Quote expires after 30 minutes; retries are disabled. Durable exact SQL readback confirmed reservation `1a652f7a-fa51-480a-9530-43b02e6b5cf0`, run `6e6146ce-1d2b-4cf9-9567-202611270001`, **100 held cents, no reconciled actual cost**. No further paid call is authorized from this unresolved allowance. No response-based release was performed.

## Limits — not a fabricated full E2E claim

- The saved PDFs intentionally retain **OCR NOT LIVE** in DEMO names: the **application's extraction/review data was seeded**, and the independent live OCR call did not drive those fields. All four files contain the unmistakably synthetic generic fixed PDF, not realistic passport or certificate personal data.
- No live Vertex extraction/classification was executed; no real WhatsApp messages were sent (`RecordingWhatsappGateway` only). Application intake/media/OCR/AI ports in the save runner are disabled, not successful mocks.
- Consequently **P5.6 whole live sandbox journey remains unchecked**. This closes real owner-specific Google saving and separate actual OCR readiness, not signed real WhatsApp attachment → live OCR + live AI → review → approval → Google as one uninterrupted production journey.
- No public student intake, attachment enablement, live pilot restart/configuration/DB change, real student data access, ownership inference for “direct”, migration of existing records, commit, push, OpenCode, new dependency or new budgeting architecture.

## Executed checks and files

`npx --no-install tsx scripts/google-demo-workflow.ts --execute-synthetic-demo` exited 0 at 07:04:54 UTC. The runner is deliberately single-use on its exact local DEMO database and hardcoded newly created resources; it refuses existing applications and nonempty destination content before setup. It does not load `.env` or infer production targets. Two initial setup mistakes (owner map extra `root` field, missing `.sheets` dereference) were corrected before any application sync. An interrupted setup containing only exact known headers is safe to resume. The completed run must not be blindly rerun.

Fresh established isolated harness `python3 deploy/native-scanner/verify-checks.py` exited **0**: typecheck, ESLint, scratch build, **214 unit tests / 160 integration tests / 2 E2E tests** passed. Known unrelated passing retired transport fixture still prints `TypeError: pool.query is not a function`; no warning-free claim. These regressions use no external providers.

Evidence: `GOOGLE_DEMO_WORKFLOW_EVIDENCE.json`, `GOOGLE_DEMO_INDEPENDENT_READBACK.json`. After acceptance, synthetic application DB was checkpointed privately to `database.sql` and only its task-owned disposable container was stopped/removed (absence read back). The isolated OCR ledger container was cleanly stopped, **not deleted**; its durable host data and unresolved reservation remain intact. No pilot container was stopped. Private scratch execution/quote/readback artifacts live at `/home/ubuntu/.hermes/cache/scratch/po-google-demo/`; financial durable data remains `/var/lib/paperoffice/ocr-verification/data`. Never delete/reset the financial ledger to gain another call.
