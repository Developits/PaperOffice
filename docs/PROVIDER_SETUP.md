# Provider setup checklist (no credentials in this repository)

Primary WhatsApp transport is **OpenWA**, a self-hosted WhatsApp Web gateway (`WHATSAPP_PROVIDER=openwa`, webhook `POST /webhooks/openwa`). **Gupshup WhatsApp Business API** (`WHATSAPP_PROVIDER=gupshup`, `POST /webhooks/gupshup`) and **Meta Cloud API** (`WHATSAPP_PROVIDER=meta`, `POST /webhooks/whatsapp`) remain available as optional fallbacks. Keep all secrets out of source code, Git commits, Docker images, reports, and logs.

## Risk notice for OpenWA

OpenWA links a real WhatsApp account through the unofficial WhatsApp Web/Baileys protocol. It is **not** the official Meta Cloud API. OpenWA's own documentation warns that account restriction or a permanent ban is always possible and recommends a dedicated number you can afford to lose. The owner selected OpenWA for this deployment; use a dedicated test/business number where possible, keep message volume low, and never treat this channel as equivalent to an official BSP for regulatory purposes.

## Never do this

- Do not paste API keys, OpenWA API keys, webhook secrets, Gupshup tokens, refresh tokens, service-account JSONs, database passwords, or real student passport data into chat, source, `.env.example`, reports, tests, Docker layers, or git commits.
- Do not expose the OpenWA dashboard or API port to the public internet. Publish only the PaperOffice HTTPS endpoint through Caddy; keep OpenWA on a private Docker network or localhost.
- Keep `DIRECT_SENSITIVE_MEDIA_ENABLED=false` during local synthetic testing.

## Runtime secrets & configuration (`.env` / mounted `0600` files)

| Purpose | Config name | Notes |
|---|---|---|
| WhatsApp transport | `WHATSAPP_PROVIDER` | `openwa` (primary), `gupshup`, or `meta` |
| OpenWA base URL | `OPENWA_BASE_URL` | Default `http://127.0.0.1:2785`; must be reachable from the API/worker containers |
| OpenWA API key | `OPENWA_API_KEY` | Sent as `X-API-Key`; create an operator key in the OpenWA dashboard |
| OpenWA session id | `OPENWA_SESSION_ID` | The linked session UUID shown by OpenWA; webhook events from any other session are rejected |
| OpenWA webhook secret | `OPENWA_WEBHOOK_SECRET` | Fail-closed HMAC-SHA256 secret; OpenWA sends `X-OpenWA-Signature: sha256=<hex>` |
| OpenWA timeout | `OPENWA_TIMEOUT_MS` | Default `30000` |
| Gupshup API key (fallback) | `GUPSHUP_API_KEY` | Sent in `apikey` header to `api.gupshup.io` when `PROVIDER_MODE=live` |
| Gupshup app & source number | `GUPSHUP_APP_NAME`, `GUPSHUP_SOURCE_NUMBER` | App name and E.164 number without `+` |
| Gupshup webhook secret | `GUPSHUP_WEBHOOK_TOKEN` | Validated via `x-gupshup-webhook-token` header (preferred) or `?token=` |
| Allowed Gupshup media hosts | `GUPSHUP_ALLOWED_MEDIA_HOSTS` | Default `filemanager.gupshup.io` |
| Admin WhatsApp numbers | `ADMIN_WA_ALLOWLIST` | Comma-separated E.164 admin phone numbers (without `+`) authorized to send `APPROVE ... Mukter\|Own` |
| Admin operational CLI token | `ADMIN_OPERATIONS_TOKEN` | Protects `/readyz`, `/metrics`, and `scripts/admin-cli.ts` |
| GCP Service Account JSON | `GOOGLE_APPLICATION_CREDENTIALS_FILE` | Used by `ServiceAccountTokenProvider` for Document AI & Vertex AI |
| Workspace OAuth Refresh Token | `GOOGLE_WORKSPACE_REFRESH_TOKEN_FILE` | Required when owning files in personal Google Drive |
| Encryption & HMAC keys | `FIELD_ENCRYPTION_KEY_FILE`, `TEMP_ENCRYPTION_KEY_FILE`, `PASSPORT_HMAC_KEY_FILE` | 32-byte keys (`chmod 600`; auto-generated in `ENVIRONMENT=local`, required mounted files in `production`) |

## Local OpenWA setup (synthetic development)

1. Run OpenWA with Docker on a private port (example; follow OpenWA's own compose file for the current image name):
   ```bash
   docker run -d --name paperoffice-openwa \
     --restart unless-stopped --stop-timeout 75 \
     --add-host=host.docker.internal:host-gateway \
     -p 127.0.0.1:2785:2785 \
     -v paperoffice_openwa_data:/app/data \
     -e RESOLVE_LID_TO_PHONE=true \
     -e CHAT_MEDIA_ARCHIVE_ENABLED=true \
     -e SSRF_ALLOWED_HOSTS=host.docker.internal \
     ghcr.io/rmyndharis/openwa:latest
   ```
   Confirm `GET http://127.0.0.1:2785/api/health` answers and copy the auto-generated key from `/app/data/.api-key` into `OPENWA_API_KEY` in `.env` (never print or commit it).
2. Create/link a session in the OpenWA dashboard (QR or pairing code). Copy its session UUID into `OPENWA_SESSION_ID`.
3. In OpenWA, create a webhook for that session:
   - **URL:** `http://host.docker.internal:3000/webhooks/openwa` (for local Docker-to-host testing with `SSRF_ALLOWED_HOSTS=host.docker.internal`) or `https://<public-host>/webhooks/openwa`
   - **Events:** `message.received`, `message.ack`, `message.failed` (optionally `session.status`; it is acknowledged and ignored)
   - **Secret:** the same random value as `OPENWA_WEBHOOK_SECRET`
4. Keep `ENVIRONMENT=local`, `PROVIDER_MODE=mock` (no outbound calls), `WHATSAPP_PROVIDER=openwa`, `DIRECT_SENSITIVE_MEDIA_ENABLED=false`, and a random non-placeholder `OPENWA_WEBHOOK_SECRET` in `.env` (`chmod 600 .env`).
5. Start PostgreSQL and apply migrations:
   ```bash
   sudo systemctl stop postgresql || true
   sudo docker compose -f compose.yaml -f compose.dev.yaml up -d postgres
   npm run migrate
   ```
6. Start the backend, worker, and scheduler, then expose port 3000 with a Cloudflare Quick Tunnel:
   ```bash
   npm run build
   npm start
   npm run worker
   npm run scheduler
   cloudflared tunnel --url http://localhost:3000
   ```
7. Send a synthetic text (for example `START`) from a test phone to the linked number. Verify `POST /webhooks/openwa` returns `200` and the row appears in `inbound_messages`.

### OpenWA media behaviour

- Inbound media is fetched through `GET /api/sessions/{sessionId}/messages/{chatId}/{messageId}/media`.
- The webhook payload may inline base64 media or replace it with an `{ omitted: true, sizeBytes }` marker. PaperOffice always resolves the stored message media endpoint, so large media does not need to be inlined.
- Keep OpenWA's media storage enabled. If OpenWA stores no bytes for a message, PaperOffice cannot stage that document and will not create a usable document row.
- PaperOffice rejects group, channel, status-broadcast and own-send echo events. Only individual student chats are processed.

### OpenWA feature limits in this adapter

- WhatsApp interactive quick-reply buttons are not exposed by OpenWA. If a caller supplies buttons, the adapter renders their titles as a numbered text list. The current workflow sends text commands, so no production button id is lost.
- Gupshup/Meta approved templates are not available. Template messages are sent as plain text; the outbox service-window policy still applies.
- Delivery acknowledgements arrive as `message.ack` / `message.failed` and reconcile `UNKNOWN` outbox rows.

## Gupshup fallback setup (optional)

1. Set `WHATSAPP_PROVIDER=gupshup` and populate `GUPSHUP_API_KEY`, `GUPSHUP_APP_NAME`, `GUPSHUP_SOURCE_NUMBER`, `GUPSHUP_WEBHOOK_TOKEN`.
2. In the Gupshup Dashboard configure the callback URL `https://<host>/webhooks/gupshup`, payload format `Gupshup format (v2)`, custom header `x-gupshup-webhook-token`, and events `Message`, `Enqueued`, `Failed`, `Sent`, `Delivered`, `Read`.
3. Keep `GUPSHUP_ALLOWED_MEDIA_HOSTS=filemanager.gupshup.io` so inbound media downloads cannot target arbitrary hosts.

## Live / OVH VPS portability checklist

1. Replace the Quick Tunnel URL with a permanent Caddy HTTPS domain. Route `/webhooks/openwa`, `/webhooks/gupshup` (if used), and `/healthz` to `api:3000`; never publish PostgreSQL or the OpenWA API port in `compose.yaml`.
2. Run OpenWA on the same private network as the API/worker (or on `127.0.0.1`) and set `OPENWA_BASE_URL` accordingly.
3. Mount `0600` read-only secret key files (`temp.key`, `field.key`, `passport.key`) and GCP/Workspace credentials.
4. Configure the Document AI processor, Vertex AI model/location, Drive roots (`DRIVE_ROOT_MUKTER`, `DRIVE_ROOT_OWN`), and `SHEETS_ID` (`Students` tab).
5. Set `PROVIDER_MODE=live` and `SCANNER_MODE=native` only when ready for live API traffic. Keep `OPENWA_WEBHOOK_SECRET` and `OPENWA_API_KEY` out of shell history and process listings where possible.

## Verification before live calls

```bash
npm run test:all
npm run build
sudo docker compose -f compose.yaml -f compose.dev.yaml config --quiet
```
