# OpenWA 5.14.1 messaging-only gateway

## Verified contract, not the old custom session API

Checked npm tarballs `@open-wa/wa-automate@5.14.1` and
`@open-wa/integration-webhook@5.14.1`, plus upstream checkout
`cd9d91646f8c63270fc4e5bfb7dc6e0d6d7dfa78`.

* Send: `POST /api/messages/sendText`, `X-API-Key`, JSON
  `{ "to": "<digits>@c.us", "content": "text" }`. Success is
  `{ "success": true, "data": "true_<jid>_<message-key>" }`.
  This is a returned message ID, **not proof of delivery/read**.
* The stock webhook plugin has **no native HMAC/signature header**. It sends
  configured static headers unchanged. Its envelope is
  `{webhookId, sessionId, event, payload, timestamp: <milliseconds>}`;
  `message.received` uses `payload.message`, message text type `chat`, and
  `isGroupMsg`. `webhookId` identifies the plugin instance, not an event.
* Therefore this setup adds a small **PaperOffice-owned loopback relay**, not an
  invented OpenWA endpoint. Plugin -> `127.0.0.1:8091/events` authenticates with
  a distinct `X-Webhook-Secret`; relay signs unchanged bytes with SHA256 HMAC,
  sends `X-OpenWA-Signature: sha256=<hex>` to PaperOffice's existing webhook.
  Relay failure returns 503 so upstream durable delivery retains retry ownership.
* Native receipts are `ack.changed` / `payload.ack`, **not** the legacy custom
  `message.ack` format. This pilot forwards only `message.received`; native
  receipt reconciliation is not enabled. Do not claim receipt support.
* Phone-keyed `@c.us` messages work with the existing strict allowlist. Unresolved
  `@lid` senders are intentionally denied; never infer a phone from a LID.
* Easy API media resolution is explicitly disabled. The old session/media routes
  remain available only with adapter `protocol: 'session-api'` for historical
  custom-gateway tests. They are not upstream endpoints. Runtime default is now
  `easy-api`, so no extra environment/config flag is needed for this pilot.
* sendText has no verified HTTP idempotency facility. Easy API sends make one
  attempt only. Transport failures, HTTP errors, invalid JSON or invalid returned
  IDs become `UNKNOWN`, not outbox retry; inspect chat manually before resending.
  An unknown local placeholder ID cannot automatically correlate a native receipt.

Evidence:

* https://openwa.dev/docs/guides/receive-webhooks (explicitly documents unsigned
  static headers, `payload.message`, `chat`, and plugin configuration)
* https://openwa.dev/docs/guides/send-message-api
* https://github.com/open-wa/wa-automate-nodejs/blob/cd9d91646f8c63270fc4e5bfb7dc6e0d6d7dfa78/packages/api/src/createApiMiddleware.ts
* Same commit: `packages/api/src/createApiServer.ts` (`/qr`, `/health`, API mount),
  `packages/schema/src/methods/messaging.ts` (sendText and returned ID regex),
  `packages/client/src/methods/messaging.ts` (unknown send outcome),
  `integrations/webhook/src/plugin.ts`, `integrations/webhook/src/deliverer.ts`.
* Downloaded npm source under
  `/home/ubuntu/.hermes/cache/scratch/openwa-contract/`; package plugin's
  `dist/index.mjs` lines 152–160 and 294–300 show exact transport/envelope.

## Built image and verification

Do not use the existing `openwa/wa-automate` image's legacy entrypoint: its old
`bin/server.js` wrapper is not evidence of a v5 CLI. This directory provides a
separate Node 26 + Chromium image with exact OpenWA packages. It was actually
built locally as `paperoffice-openwa:5.14.1` (image ID `6fcf4f9b4f68`).
No gateway service/browser/WhatsApp session was started during verification.

```sh
sudo docker build -t paperoffice-openwa:5.14.1 deploy/openwa
# Offline contract exercise: synthetic client/events, real installed API/plugin.
sudo docker run --rm --network none --entrypoint node \
  -v "$PWD/deploy/openwa/contract-smoke.mjs:/opt/openwa/contract-smoke.mjs:ro" \
  -e OPENWA_SESSION_ID=pilot -e OPENWA_API_KEY=test-key \
  -e OPENWA_PLUGIN_SECRET=test-plugin \
  paperoffice-openwa:5.14.1 /opt/openwa/contract-smoke.mjs
node --test deploy/openwa/relay.test.mjs
```

The contract smoke passed installed API sendText, config schema validation,
synthetic `/qr` retrieval, and actual webhook plugin -> HMAC relay delivery.
This does not prove a real WhatsApp connection or delivery.

**Dependency warning:** npm audit reports 8 high entries, all stemming from
`image-size` ICNS-parser denial of service GHSA-w3rx-r6r6-pgpr (transitive through
`datauri`, `pico-s3`, and OpenWA packages). No automatic downgrade/override was
applied. Keep this a private text-only pilot; review/update the transitive
package before broad use or accepting media. Audit report:
`/home/ubuntu/.hermes/cache/scratch/openwa-contract/npm-audit.json`.

## Private-only launch (operator action, not executed)

Use Linux host networking deliberately: **both gateway and relay bind loopback**,
not a published Docker port. PaperOffice must be on the same host, listening at
the relay target (example `http://127.0.0.1:3000/webhooks/openwa`). Verify its real
port first. Do not publish 8080/8091, proxy `/qr`, or expose `/health` publicly:
upstream includes QR material there without API-key enforcement.

Create a mode-600 Docker env file outside the repository, with independently
generated secrets, and configure PaperOffice to use the same API/session/HMAC
values:

```dotenv
OPENWA_SESSION_ID=paperoffice-pilot
OPENWA_API_KEY=<generated-api-key>
OPENWA_PLUGIN_SECRET=<separate-generated-relay-hop-secret>
OPENWA_WEBHOOK_SECRET=<same-HMAC-secret-as-PaperOffice>
OPENWA_RELAY_TARGET=http://127.0.0.1:3000/webhooks/openwa
```

PaperOffice: `WHATSAPP_PROVIDER=openwa`, `OPENWA_BASE_URL=http://127.0.0.1:8080`,
`LIVE_MESSAGING_ONLY=true`, strict nonempty `LIVE_PILOT_WA_ALLOWLIST`, and all other
live safety requirements from the main pilot runbook. Never put placeholder
secret values from this example into service configuration.

```sh
# Run only when the operator is ready for QR generation. This does not scan/link.
sudo docker run -d --name paperoffice-openwa-pilot \
  --network host --shm-size=1g --restart=no \
  --env-file /absolute/private/path/openwa.env \
  --mount type=volume,source=paperoffice-openwa-pilot,target=/data \
  paperoffice-openwa:5.14.1
```

Read QR on this machine only with `curl -fsS http://127.0.0.1:8080/qr`.
The verified route returns JSON `{qr: <raw QR string>, note: ...}` or 404 while
unavailable. The CLI also renders a terminal QR. If desired, render the raw string
without a public service:

```sh
curl -fsS http://127.0.0.1:8080/qr | \
  sudo docker exec -i paperoffice-openwa-pilot node -e \
  'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>require("qrcode-terminal").generate(JSON.parse(s).qr,{small:true}));'
```

Treat the QR and persistent `/data` volume as credentials. Do not scan on the
user's behalf. No linked account, outbound send, Google API call, public webhook,
or service deployment was performed by the contract verification.
