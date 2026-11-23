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
- `curl http://localhost:3000/` → `{"service":"PaperOffice","ok":true,"whatsappProvider":"openwa","webhook":"/webhooks/openwa"}`
- `curl http://localhost:3000/healthz` → `ok: true`, `sensitiveMediaEnabled: false` (in local synthetic mode)
- `curl -i -X POST http://localhost:3000/webhooks/openwa -d '{}'` → `403 Forbidden` (missing signature rejected)
- Signed `POST /webhooks/openwa` with `X-OpenWA-Signature: sha256=<HMAC>` → `200 OK`

OpenWA itself runs privately on `127.0.0.1:2785` by default. Link a session in its dashboard, then register `https://<public-host>/webhooks/openwa` for `message.received`, `message.ack`, and `message.failed` with the same secret as `OPENWA_WEBHOOK_SECRET`.

## Local troubleshooting

- **`password authentication failed for user "paperoffice"`**: Host Debian `postgresql` service grabbed port `5432`. Run `sudo systemctl stop postgresql` and restart Compose postgres (`sudo docker compose -f compose.yaml -f compose.dev.yaml up -d postgres`).
- **`403 Forbidden` on `/webhooks/openwa`**: Verify `OPENWA_WEBHOOK_SECRET` in `.env` is not empty or `replace_me`, and that the OpenWA webhook secret matches it exactly. OpenWA signs the raw body with HMAC-SHA256 in `X-OpenWA-Signature: sha256=<hex>`.
- **`403 Forbidden` on `/webhooks/openwa` with a valid signature**: The event's `sessionId` does not match `OPENWA_SESSION_ID`. Copy the session UUID from the OpenWA dashboard.
- **No OpenWA outbound reply sent**: In local safe testing `PROVIDER_MODE=mock` records outbound messages in memory without calling OpenWA. Switch to `PROVIDER_MODE=live` only when explicitly testing live delivery, and confirm `OPENWA_API_KEY` and `OPENWA_SESSION_ID`.
- **OpenWA session disconnected**: Re-link the session in the OpenWA dashboard (QR/pairing code). Keep the session volume mounted so credentials survive restarts.
- **Inbound files return `200 OK` without staging**: Expected when `DIRECT_SENSITIVE_MEDIA_ENABLED=false` (synthetic/safe local mode), or when OpenWA stored no media bytes for the message.
- **Quick Tunnel URL changes on restart**: `trycloudflare.com` Quick Tunnel hostnames are ephemeral. After restarting `cloudflared`, update `PUBLIC_BASE_URL` and the OpenWA webhook URL.
- **Gupshup fallback `403`**: Verify `GUPSHUP_WEBHOOK_TOKEN` and the `x-gupshup-webhook-token` header; see `docs/PROVIDER_SETUP.md`.

## OVH VPS deployment (portable production path)

1. Provision VPS with Docker + Compose + Caddy (exposing 80/443 only); never publish PostgreSQL port `5432` in `compose.yaml`.
2. Mount read-only secret files (`0600`): `temp.key`, `field.key`, `passport.key`, GCP service-account JSON, and Workspace refresh token.
3. Configure `CADDY_DOMAIN` and `CADDY_EMAIL`, run `npm run migrate` after snapshot/backup, then:
   ```bash
   docker compose -f compose.yaml -f compose.prod.yaml up -d
   ```
4. Update the OpenWA webhook URL to `https://<domain>/webhooks/openwa` (events `message.received`, `message.ack`, `message.failed`) with the production `OPENWA_WEBHOOK_SECRET`. If Gupshup is used as fallback, update its Callback URL to `https://<domain>/webhooks/gupshup` with `x-gupshup-webhook-token`.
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
