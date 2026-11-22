# PaperOffice — Local Gupshup Webhook Setup Report

**Date:** 2026-11-22  
**Project Directory:** `/home/nahid/Workspace/PaperOffice`  
**Mode:** Local synthetic testing (`ENVIRONMENT=local`, `PROVIDER_MODE=mock`, `DIRECT_SENSITIVE_MEDIA_ENABLED=false`)  
**Note:** No secrets, tokens, API keys, passwords, credentials, or `.env` file contents are included in this report.

---

## A. Environment

| Component | Status / Version |
|---|---|
| Operating System | Debian GNU/Linux 13 (`trixie`) |
| Node.js | `v26.13.1` |
| npm | `11.20.0` |
| Docker | `26.1.5+dfsg1` (build `a72d7cd`), daemon running |
| Cloudflared | `2026.11.1` (built `2026-11-17-15:04 UTC`), installed via official Cloudflare Debian APT repo (`pkg.cloudflare.com/cloudflared`) |
| PostgreSQL | PostgreSQL 17 running in Docker Compose container `paperoffice-postgres-1` (`healthy`, bound only to `127.0.0.1:5432`); migrations current (`0000_tracker` through `0004_outbox_error_code`, 29 domain tables + `pgboss` schema) |

Local `.env` status:
- Confirmed excluded from Git via `.gitignore` (`.gitignore:5:.env`), file permissions locked to `0600`.
- Non-secret runtime settings verified: `ENVIRONMENT=local`, `WHATSAPP_PROVIDER=gupshup`, `PROVIDER_MODE=mock`, `SCANNER_MODE=mock`, `DIRECT_SENSITIVE_MEDIA_ENABLED=false`, `GUPSHUP_APP_NAME=PaperOffice`, `GUPSHUP_SOURCE_NUMBER=91XXXXXXXXXX`, `PORT=3000`.
- Existing real `GUPSHUP_API_KEY` was preserved untouched.
- Strong random secrets were generated locally into `.env` for `GUPSHUP_WEBHOOK_TOKEN` and `ADMIN_OPERATIONS_TOKEN` (replacing `replace_me` placeholders; values not printed).
- Variables still set to placeholders / empty (not needed for local `PROVIDER_MODE=mock` webhook testing, required later for live Google/Admin flows): `ADMIN_WA_ALLOWLIST`, `GCP_PROJECT_ID`, `DOCUMENT_AI_PROCESSOR_ID`, `GOOGLE_APPLICATION_CREDENTIALS_FILE`, `SHEETS_ID`, `DRIVE_ROOT_MUKTER`, `DRIVE_ROOT_OWN`.

---

## B. Backend

- **Server running:** Yes (`node dist/index.js`)
- **Local URL:** `http://localhost:3000`
- **Root check (`GET /`):** `200 OK` (33.3 ms) — `{"service":"PaperOffice","ok":true,"whatsappProvider":"gupshup","webhook":"/webhooks/gupshup"}`
- **Health check (`GET /healthz`):** `200 OK` (2.3 ms) — `{"ok":true,"environment":"local","providerMode":"mock","whatsappProvider":"gupshup","sensitiveMediaEnabled":false}`
- **Readiness check (`GET /readyz`):** `403 Forbidden` without `x-admin-token`; `200 OK` (11.8 ms) with valid `x-admin-token` reporting all 5 migrations current.
- **Webhook endpoint (`POST /webhooks/gupshup`):** Operational and authenticated via `x-gupshup-webhook-token` (1.1–2.5 ms locally).
- **Worker and scheduler status:**
  - Worker (`node dist/worker.js`): Running (`pg-boss schema=pgboss, mode=mock, scanner=mock`, heartbeat verified).
  - Scheduler (`node dist/scheduler.js`): Running cleanly with zero errors after clearing leftover E2E test rows from the local database.

---

## C. Cloudflare Tunnel

- **Tunnel running:** Yes (`cloudflared tunnel --url http://localhost:3000`, QUIC protocol connected via `region1`/`region2.v2.argotunnel.com`, zero precheck failures)
- **Public HTTPS URL:** `https://depth-robots-introducing-bell.trycloudflare.com`
- **Full Gupshup callback URL:** `https://depth-robots-introducing-bell.trycloudflare.com/webhooks/gupshup`
- **`PUBLIC_BASE_URL` updated:** Yes, updated in `.env` and backend/worker/scheduler restarted cleanly.
- **External connectivity & security test results through public HTTPS tunnel:**

| Request (via public `trycloudflare.com` HTTPS) | Expected | Observed | Latency |
|---|---|---|---|
| `GET /` | `200` | `200 OK` (`whatsappProvider: "gupshup"`) | 1620.8 ms |
| `GET /healthz` | `200` | `200 OK` (`sensitiveMediaEnabled: false`) | 3609.0 ms |
| `GET /webhooks/gupshup` (no token) | `403` | `403 Forbidden` | 1212.1 ms |
| `GET /webhooks/gupshup` (valid `x-gupshup-webhook-token`) | `200` | `200 OK` | 668.9 ms |
| `POST /webhooks/gupshup` (no token) | `403` | `403 Forbidden` | 1569.7 ms |
| `POST /webhooks/gupshup` (wrong token) | `403` | `403 Forbidden` | 1331.4 ms |
| `POST /webhooks/gupshup` (auth, `{}` empty probe) | `200` | `200 OK` | 855.7 ms |
| `POST /webhooks/gupshup` (auth, `user-event` `sandbox-start`) | `200` | `200 OK` | 1391.4 ms |
| `POST /webhooks/gupshup` (auth, `message-event` `delivered`) | `200` | `200 OK` | 2193.6 ms |
| `POST /webhooks/gupshup` (auth, wrong `app` name) | `403` | `403 Forbidden` | 1007.7 ms |
| `POST /webhooks/gupshup` (auth, malformed JSON) | `400` | `400 Bad request` | 658.2 ms |

*(Note: Quick Tunnel URLs are temporary and change if `cloudflared` is restarted.)*

---

## D. Gupshup Configuration

- **App Name:** `PaperOffice`
- **Webhook Name:** `PaperOffice-Local`
- **Payload Format:** `Gupshup format (v2)`
- **Callback URL:** `https://depth-robots-introducing-bell.trycloudflare.com/webhooks/gupshup`
- **Custom Request Header Name:** `x-gupshup-webhook-token`
- **Authentication Secret Configured:** Yes — generated and stored in local `.env` as `GUPSHUP_WEBHOOK_TOKEN` (not displayed here; copy directly from local `.env` into the Gupshup Dashboard).
- **Recommended Webhook Events:**
  - `Message` (inbound `text`, `image`, `file`/`document`, `button_reply`, `list_reply`, `quick_reply`)
  - `Enqueued` (`message-event` type `enqueued`)
  - `Failed` (`message-event` type `failed`)
  - `Sent` (`message-event` type `sent`)
  - `Delivered` (`message-event` type `delivered`)
  - `Read` (`message-event` type `read`)
  - *Compatibility note:* Gupshup Sandbox connectivity/verification events (`user-event` such as `sandbox-start`, `opted-in`, `opted-out`, `billing-event`, and empty `{}` probes) are automatically acknowledged with `200 OK` without triggering student onboarding. Enable User/Sandbox events if shown in your dashboard, though the 6 events above are the core required set.
- **Dashboard Configuration Status:** **Requires manual action** — authenticated Gupshup Dashboard login is not available to this agent. Enter the exact settings above in the Gupshup Dashboard for app `PaperOffice`.

---

## E. Tests

All automated suites ran against real PostgreSQL 17 (Docker Compose) and local fake provider HTTP servers (zero chargeable external API calls):

| Suite / Check | Result |
|---|---|
| TypeScript typecheck (`npm run typecheck`) | **PASS** (0 errors) |
| ESLint (`npm run lint`) | **PASS** (0 errors/warnings) |
| Build (`npm run build`) | **PASS** (`dist/` built cleanly) |
| Unit tests (`npm test`) | **15 files / 68 tests passed, 0 failed** |
| Integration tests (`npm run test:integration`) | **18 files / 53 tests passed, 0 failed** |
| End-to-end tests (`npm run test:e2e`) | **1 file / 2 tests passed, 0 failed** |
| Full `npm run test:all` | **123 / 123 tests passed, 0 failed** |
| Webhook security & behavior checks (automated + live tunnel) | **PASS** — rejects missing/wrong `x-gupshup-webhook-token` (`403`), fails closed on empty or `replace_me` secret (`403`), rejects wrong `app` name (`403`), rejects malformed JSON (`400`), deduplicates replayed message IDs before state mutation, acknowledges `sandbox-start`/empty probes with `200` and zero onboarding rows, blocks sensitive media staging while `DIRECT_SENSITIVE_MEDIA_ENABLED=false`, and logs zero secrets or sensitive payloads. |

*Live WhatsApp Sandbox message delivery is **not** claimed verified yet because the Gupshup Dashboard webhook must first be saved by the owner and a real Sandbox message sent.*

---

## F. Changes Made

### Modified / Added Files
- `src/conversation/gupshup-webhook.ts` — hardened `verifyGupshupWebhookToken` to fail closed when `GUPSHUP_WEBHOOK_TOKEN` is empty or `replace_me`.
- `src/conversation/messages.ts` — added strict early duplicate-message short-circuit (`SELECT id FROM inbound_messages WHERE id=$1`) before any application state mutation.
- `src/jobs/outbox.ts` — added full Gupshup `message-event` handling for `enqueued`, `sent`, `delivered`, `read`, and `failed`.
- `migrations/0004_outbox_error_code.sql` — added missing `last_error_code TEXT` column on `outbox`.
- `tests/unit/gupshup-webhook.test.ts` — added fail-closed empty/placeholder token assertions.
- `tests/integration/gupshup-http.test.ts` — expanded coverage for `x-gupshup-webhook-token` header auth, wrong app (`403`), malformed JSON (`400`), `sandbox-start` probe, duplicate retry idempotency, `enqueued`/`sent`/`delivered`/`read`/`failed` DLRs, and `DIRECT_SENSITIVE_MEDIA_ENABLED=false` media blocking.
- `tests/integration/migrations.test.ts` — updated expected migration version list to include `0004_outbox_error_code`.
- `docs/PROVIDER_SETUP.md`, `docs/RUNBOOK.md`, `TASKS.md` — documented local Debian + Cloudflare Quick Tunnel startup, Gupshup Dashboard setup, troubleshooting, and OVH VPS portability.
- `docs/LOCAL_GUPSHUP_SETUP_REPORT.md` — this report.
- Local `.env` (gitignored, `0600`) — set `DIRECT_SENSITIVE_MEDIA_ENABLED=false`, generated random `GUPSHUP_WEBHOOK_TOKEN` and `ADMIN_OPERATIONS_TOKEN`, updated `PUBLIC_BASE_URL` to active Quick Tunnel URL, preserved existing `GUPSHUP_API_KEY`.

### Important Bugs Fixed
1. **Missing `outbox.last_error_code` column (`PostgreSQL 42703`):** `src/jobs/outbox.ts` updated `last_error_code` on provider send exceptions and `failed` DLRs, which crashed against PostgreSQL because the column had never been migrated. Fixed via `migrations/0004_outbox_error_code.sql` and verified in integration tests.
2. **Fail-open webhook token verification:** Previously, an empty `GUPSHUP_WEBHOOK_TOKEN` returned `true`. Hardened to fail closed on empty or `replace_me` tokens.
3. **Pre-deduplication state mutation on retried text webhooks:** `handleInboundMessage` previously checked `acceptInbound` at the end of the transaction for text messages. Moved duplicate detection before state mutation so Gupshup webhook retries are strictly idempotent.
4. **Leftover E2E test outbox row in shared local DB:** Cleared leftover synthetic test data (encrypted with ephemeral test keys) and re-seeded default owners (`Mukter`, `Own`) so the live scheduler runs cleanly with zero decryption errors.

### Remaining Problems / Limitations
- None blocking local Gupshup inbound webhook reception.
- Outbound replies stay mocked (`PROVIDER_MODE=mock`) so no chargeable Gupshup Sandbox messages are sent until you explicitly opt into live replies.
- Cloudflare Quick Tunnel URL is ephemeral (`trycloudflare.com`); restarting `cloudflared` generates a new hostname that must be updated in Gupshup Dashboard and `PUBLIC_BASE_URL`.

---

## G. Next Steps

To receive your first real **Gupshup WhatsApp Sandbox** inbound message on this local laptop:
1. Log into the **Gupshup Dashboard** → open app **`PaperOffice`** → **Webhooks** → create webhook **`PaperOffice-Local`**:
   - **Payload Format:** `Gupshup format (v2)`
   - **Callback URL:** `https://depth-robots-introducing-bell.trycloudflare.com/webhooks/gupshup`
   - **Custom Request Header:** `x-gupshup-webhook-token` = exact value of `GUPSHUP_WEBHOOK_TOKEN` from `/home/nahid/Workspace/PaperOffice/.env`
   - **Events:** `Message`, `Enqueued`, `Failed`, `Sent`, `Delivered`, `Read`
2. Save the webhook (Gupshup may send a verification/`sandbox-start` probe, which the running backend will acknowledge with `200 OK`).
3. From WhatsApp, join the Gupshup Sandbox (`91XXXXXXXXXX`) with `proxy PaperOffice`, then send a synthetic text message (e.g., `START`) and verify it appears in PostgreSQL (`inbound_messages` / `applications`) while `PROVIDER_MODE=mock` prevents any accidental outbound charge.
4. When you later want **live outbound Sandbox replies**, confirm approval, set `ADMIN_WA_ALLOWLIST` in `.env`, switch `PROVIDER_MODE=live` (note: live mode also initializes GCP/Workspace providers, so configure sandbox GCP/Workspace credentials or keep `PROVIDER_MODE=mock` until ready), and restart the backend/worker/scheduler.

---

## H. Exact Instructions for ChatGPT

```text
PaperOffice local Gupshup webhook setup on Debian 13 (Trixie) is complete and verified:

Completed:
- Installed cloudflared 2026.11.1 via official Cloudflare Debian APT repo.
- Configured local .env safely (ENVIRONMENT=local, WHATSAPP_PROVIDER=gupshup, PROVIDER_MODE=mock, DIRECT_SENSITIVE_MEDIA_ENABLED=false, GUPSHUP_APP_NAME=PaperOffice, GUPSHUP_SOURCE_NUMBER=91XXXXXXXXXX; preserved existing GUPSHUP_API_KEY; generated random GUPSHUP_WEBHOOK_TOKEN and ADMIN_OPERATIONS_TOKEN; chmod 600; gitignored).
- Hardened webhook security & fixed bugs: fail-closed x-gupshup-webhook-token check, early duplicate message short-circuit, full Gupshup message-event DLR support, and migration 0004_outbox_error_code.sql fixing missing outbox.last_error_code column.
- Passed all checks: typecheck, lint, build, 68 unit tests, 53 PostgreSQL 17 integration tests, 2 E2E tests (123/123 passed).
- Running now on the laptop: Docker PostgreSQL 17 (healthy, 5 migrations applied), Hono API on http://localhost:3000, pg-boss worker, scheduler (zero errors), and Cloudflare Quick Tunnel at https://depth-robots-introducing-bell.trycloudflare.com.
- Verified external HTTPS access to https://depth-robots-introducing-bell.trycloudflare.com/webhooks/gupshup (403 on missing/wrong token or wrong app, 400 on bad JSON, 200 on authorized probes and message-event DLRs).

What remains:
- Manual Gupshup Dashboard webhook configuration (agent cannot log into Gupshup Dashboard).
- Sending a real WhatsApp Sandbox message (`proxy PaperOffice` to 91XXXXXXXXXX, then `START`) to confirm inbound persistence end-to-end.
- Outbound messaging remains in PROVIDER_MODE=mock (no chargeable messages) and DIRECT_SENSITIVE_MEDIA_ENABLED=false (no real identity-document intake) until explicitly changed.

Next user action:
In the Gupshup Dashboard for app `PaperOffice`, create webhook `PaperOffice-Local` with Payload Format `Gupshup format (v2)`, Callback URL `https://depth-robots-introducing-bell.trycloudflare.com/webhooks/gupshup`, Custom Header `x-gupshup-webhook-token` set to the local `.env` `GUPSHUP_WEBHOOK_TOKEN` value, and events `Message, Enqueued, Failed, Sent, Delivered, Read`, then send a test text via Gupshup Sandbox.
```
