# Provider setup checklist (no credentials in this repository)

Primary WhatsApp BSP is **Gupshup WhatsApp Business API** (`WHATSAPP_PROVIDER=gupshup`, webhook `POST /webhooks/gupshup`). Keep all secrets out of source code, Git commits, Docker images, reports, and logs.

## Never do this

- Do not paste API keys, Customer App Tokens, Account Secrets, webhook tokens, refresh tokens, service-account JSONs, database passwords, or real student passport data into chat, source, `.env.example`, reports, tests, Docker layers, or git commits.
- Do not add unofficial WhatsApp clients.
- Keep `DIRECT_SENSITIVE_MEDIA_ENABLED=false` during local synthetic testing.

## Runtime secrets & configuration (`.env` / mounted `0600` files)

| Purpose | Config name | Notes |
|---|---|---|
| Gupshup API key | `GUPSHUP_API_KEY` | Sent in `apikey` header to `api.gupshup.io` when `PROVIDER_MODE=live` |
| Gupshup app & source number | `GUPSHUP_APP_NAME`, `GUPSHUP_SOURCE_NUMBER` | App name (`PaperOffice`) and E.164 WhatsApp number without `+` (Sandbox: `91XXXXXXXXXX`) |
| Gupshup webhook secret | `GUPSHUP_WEBHOOK_TOKEN` | Fail-closed secret validated via `x-gupshup-webhook-token` header (preferred) or `?token=` query parameter |
| Allowed Gupshup media hosts | `GUPSHUP_ALLOWED_MEDIA_HOSTS` | Default `filemanager.gupshup.io` (prevents SSRF on inbound media downloads) |
| Admin WhatsApp numbers | `ADMIN_WA_ALLOWLIST` | Comma-separated E.164 admin phone numbers (without `+`) authorized to send `APPROVE ... Mukter\|Own` |
| Admin operational CLI token | `ADMIN_OPERATIONS_TOKEN` | Protects `/readyz`, `/metrics`, and `scripts/admin-cli.ts` |
| GCP Service Account JSON | `GOOGLE_APPLICATION_CREDENTIALS_FILE` | Used by `ServiceAccountTokenProvider` for Document AI & Vertex AI (and Shared Drive if applicable) |
| Workspace OAuth Refresh Token | `GOOGLE_WORKSPACE_REFRESH_TOKEN_FILE` | Required when owning files in personal Google Drive (`GOOGLE_WORKSPACE_CLIENT_ID` + `GOOGLE_WORKSPACE_CLIENT_SECRET`) |
| Encryption & HMAC keys | `FIELD_ENCRYPTION_KEY_FILE`, `TEMP_ENCRYPTION_KEY_FILE`, `PASSPORT_HMAC_KEY_FILE` | 32-byte keys (`chmod 600`; auto-generated in `ENVIRONMENT=local`, required mounted files in `production`) |

## Local Debian + Cloudflare Quick Tunnel setup (Sandbox Development)

1. Keep `ENVIRONMENT=local`, `PROVIDER_MODE=mock`, `WHATSAPP_PROVIDER=gupshup`, `DIRECT_SENSITIVE_MEDIA_ENABLED=false`, `GUPSHUP_APP_NAME=PaperOffice`, `GUPSHUP_SOURCE_NUMBER=91XXXXXXXXXX`, and a random non-placeholder `GUPSHUP_WEBHOOK_TOKEN` in `.env` (`chmod 600 .env`).
2. Start local PostgreSQL 17 and apply migrations:
   ```bash
   sudo systemctl stop postgresql || true
   sudo docker compose -f compose.yaml -f compose.dev.yaml up -d postgres
   npm run migrate
   ```
3. Start the local backend, worker, and scheduler:
   ```bash
   npm run build
   npm start
   npm run worker
   npm run scheduler
   ```
4. Start a temporary Cloudflare Quick Tunnel (no Cloudflare account or domain needed):
   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```
   Copy the generated `https://<random>.trycloudflare.com` hostname and update `PUBLIC_BASE_URL` in `.env` if needed.
5. Configure the Gupshup Dashboard webhook for app `PaperOffice`:
   - **Webhook Name:** `PaperOffice-Local`
   - **Payload Format:** `Gupshup format (v2)`
   - **Callback URL:** `https://<generated-hostname>.trycloudflare.com/webhooks/gupshup`
   - **Custom Request Header:** `x-gupshup-webhook-token` = value of `GUPSHUP_WEBHOOK_TOKEN` from local `.env`
   - **Events:** `Message`, `Enqueued`, `Failed`, `Sent`, `Delivered`, `Read` (plus `User Event` / `Sandbox` connectivity events if offered; `/webhooks/gupshup` safely acknowledges `user-event` / `sandbox-start` and empty probes with `200 OK`).

## Live / OVH VPS portability checklist

When moving from local Quick Tunnel to the OVH VPS:
1. Replace the Quick Tunnel URL with your permanent Caddy HTTPS domain (`https://<domain>/webhooks/gupshup`), keeping `Caddyfile` routing `/webhooks/gupshup` and `/healthz` to `api:3000` and keeping PostgreSQL unpublished in `compose.yaml`.
2. Mount `0600` read-only secret key files (`temp.key`, `field.key`, `passport.key`) and GCP/Workspace credentials.
3. Configure Document AI processor, Vertex AI model/location, Drive roots (`DRIVE_ROOT_MUKTER`, `DRIVE_ROOT_OWN`), and `SHEETS_ID` (`Students` tab).
4. Set `PROVIDER_MODE=live` and `SCANNER_MODE=native` only when ready for live API traffic.

## Verification before live calls

```bash
npm run test:all
npm run build
sudo docker compose -f compose.yaml -f compose.dev.yaml config --quiet
```
