# Operations runbook

Covers both **local Debian development with Cloudflare Quick Tunnel** and **portable OVH VPS production deployment** using Docker Compose + Caddy. Technical security controls (webhook authentication, encrypted fields/staging, redacted logs, private DB network) remain active in every environment.

## Local Debian development & Quick Tunnel startup

```bash
# 1. Ensure Docker PostgreSQL 17 owns localhost:5432 (apt postgresql can reclaim it after reboot)
sudo systemctl stop postgresql || true
sudo docker compose -f compose.yaml -f compose.dev.yaml up -d postgres

# 2. Apply migrations and build
npm run migrate
npm run build

# 3. Start API, worker, and scheduler (in separate terminals or process manager)
npm start
npm run worker
npm run scheduler

# 4. Expose port 3000 over HTTPS via Cloudflare Quick Tunnel
cloudflared tunnel --url http://localhost:3000
```

Quick local checks:
- `curl http://localhost:3000/` → `{"service":"PaperOffice","ok":true,"whatsappProvider":"gupshup","webhook":"/webhooks/gupshup"}`
- `curl http://localhost:3000/healthz` → `ok: true`, `sensitiveMediaEnabled: false` (in local synthetic mode)
- `curl -i -X POST http://localhost:3000/webhooks/gupshup -d '{}'` → `403 Forbidden` (missing token rejected)
- Authorized `POST /webhooks/gupshup` with `x-gupshup-webhook-token` header → `200 OK`

## Local troubleshooting

- **`password authentication failed for user "paperoffice"`**: Host Debian `postgresql` service grabbed port `5432`. Run `sudo systemctl stop postgresql` and restart Compose postgres (`sudo docker compose -f compose.yaml -f compose.dev.yaml up -d postgres`).
- **`403 Forbidden` on `/webhooks/gupshup`**: Verify `GUPSHUP_WEBHOOK_TOKEN` in `.env` is not empty or `replace_me`, and that the request sends the exact secret in header `x-gupshup-webhook-token` (or `?token=`) and `app` matches `GUPSHUP_APP_NAME` (`PaperOffice`).
- **Quick Tunnel URL changes on restart**: `trycloudflare.com` Quick Tunnel hostnames are ephemeral. After restarting `cloudflared`, update `PUBLIC_BASE_URL` in `.env` and update the Callback URL in the Gupshup Dashboard.
- **No outbound WhatsApp reply sent**: In local safe testing `PROVIDER_MODE=mock` records outbound messages in memory without calling `api.gupshup.io` (zero charges). Switch to `PROVIDER_MODE=live` only when explicitly testing live Gupshup delivery.
- **Inbound files return `200 OK` without staging**: Expected when `DIRECT_SENSITIVE_MEDIA_ENABLED=false` (synthetic/safe local mode).

## OVH VPS deployment (portable production path)

1. Provision VPS with Docker + Compose + Caddy (exposing 80/443 only); never publish PostgreSQL port `5432` in `compose.yaml`.
2. Mount read-only secret files (`0600`): `temp.key`, `field.key`, `passport.key`, GCP service-account JSON, and Workspace refresh token.
3. Configure `CADDY_DOMAIN` and `CADDY_EMAIL`, run `npm run migrate` after snapshot/backup, then:
   ```bash
   docker compose -f compose.yaml -f compose.prod.yaml up -d
   ```
4. Update the Gupshup Dashboard Callback URL from the temporary `trycloudflare.com` hostname to `https://<domain>/webhooks/gupshup` with the production `x-gupshup-webhook-token` header.
5. Confirm `/healthz`, protected `/readyz` and `/metrics` (with `x-admin-token`), worker heartbeat, and scheduler sweeps.

## Backup and restore

- Nightly encrypted `pg_dump`: `npm run backup` (AES-256-GCM using mounted key file).
- Before restore: pause outbound dispatch, snapshot current state, verify Drive/Sheet receipts.
- Restore into an isolated DB and run `npm run restore:verify -- <backup-path>` to reconcile permanent IDs and row revisions before resuming outbound.
- Missing staged originals require re-upload; never recreate permanent files or rows blindly.

## Incidents & operational CLI

Use `npm run admin:cli -- <command>` (requires `ADMIN_OPERATIONS_TOKEN`):
- `pause <applicationId> [reason]` / `resume <applicationId>` — human takeover
- `retry <jobId>` — requeue `DEAD`/`RETRY` job
- `list-stuck` / `list-quarantined` / `list-conflicts` — inspect blocked work
- `resolve-conflict <conflictId> <SHEET|DB|DISMISS>` — resolve 3-way Sheet edit conflict
- `approve-owner <requestId> <Mukter|Own> <adminContactId>` — admin gate recovery
- `reclassify <documentId> <CATEGORY> [partCode]` — fix misclassified attachment
- `link-contact <contactId> <applicationId>` — authorize shared/new phone number
- `set-parent-trc <applicationId> <FATHER|MOTHER> [reason]` — document single-parent TRC applicability
- `delete-student <studentId> <reason>` — audited data removal workflow
