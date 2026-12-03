# Agent instructions

Read in this order before making changes: `PRD.md`, `ARCHITECTURE.md`, `DATABASE.md`, `TASKS.md`.
PRD wins for business behaviour; the other documents specify proposed implementation.
Version 3.0 is authoritative and supersedes all earlier versions.

## Build rules (Updated 2026-11-21 — Owner Full-Build Authorization)

- Full build authorized across all phases. Operating in Bangladesh: Phase 0 blockers `P0.2` (Meta written exception) and `P0.3` (EU GDPR/DPIA/EU-only residency) are waived by the owner.
- WhatsApp transport is **Official Meta Cloud API** (text, interactive buttons, and templates only; `POST /webhooks/whatsapp`) by owner decision on 2026-12-02. OpenWA and all WhatsApp media intake are retired; all student file uploads happen via the **Cloudflare Pages Magic-Link Upload Portal** (`web/`).
- `DIRECT_SENSITIVE_MEDIA_ENABLED` is controlled by runtime configuration (default `true`); do not hardcode it `false`.
- Use synthetic data in automated unit/integration/e2e tests; live external API calls run only when `PROVIDER_MODE=live` and valid runtime secrets are supplied via `.env` / mounted key files.
- Never invent a business rule. If a rule is unclear, stop and ask the owner.
- No real secrets, full identifiers or raw OCR in source, fixtures, logs or commit messages.
- Test first where practical; every change ends with typecheck, lint and the relevant test suites.
- Update `TASKS.md` checkboxes only after a verified pass; record limitations honestly.

## Commands

```
npm install                 # pinned dependencies from package-lock.json
npm run typecheck
npm run lint
npm test                    # pure unit tests (no database)
npm run test:integration    # real PostgreSQL 17 via Docker Compose + fake HTTP provider tests
npm run test:e2e            # end-to-end synthetic flow tests
npm run test:all
sudo docker compose -f compose.yaml -f compose.dev.yaml up -d postgres
sudo docker compose -f compose.yaml -f compose.dev.yaml down
```

Keep `compose.yaml` production-safe (no published database port); the localhost database
mapping lives only in `compose.dev.yaml`.
