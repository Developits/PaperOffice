# Phase 0 owner decisions — RECORD (Updated 2026-11-21)

**Owner directive recorded (2026-11-21):** Operating in Bangladesh; EU regulatory rules (GDPR/DPIA/EU-only residency) do not apply; owner waives P0.2 and P0.3 as build/launch blockers and authorizes proceeding to full build with direct sensitive media collection enabled via runtime configuration (`DIRECT_SENSITIVE_MEDIA_ENABLED=true`).

> [!NOTE]
> Operational note (non-blocking): Meta's WhatsApp Business Messaging Policy applies globally to WABA accounts (not only the EU). Running direct ID document collection carries platform enforcement risk owned by the operator. Good technical security controls (signed webhooks, encrypted storage/fields, masked chat/log output, no secrets in Git) remain in place.

---

## P0.1 — WhatsApp BSP (Gupshup)

- [x] Owner selected **Gupshup WhatsApp Business API** (`WHATSAPP_PROVIDER=gupshup`, `POST /webhooks/gupshup`) as the primary channel (Meta Cloud API remains available as optional fallback).
- [ ] Pending concrete sandbox/live credentials in local `.env` (never committed): `GUPSHUP_API_KEY`, `GUPSHUP_APP_NAME`, `GUPSHUP_SOURCE_NUMBER`, `GUPSHUP_WEBHOOK_TOKEN`.
- Approver: owner | Date: 2026-11-22

## P0.1b — WhatsApp transport switch to OpenWA (OWNER DECISION)

- [x] Owner selected **OpenWA** (`https://github.com/rmyndharis/OpenWA`, `WHATSAPP_PROVIDER=openwa`, `POST /webhooks/openwa`) as the primary transport on 2026-11-22 after Gupshup sandbox inbound delivery was never observed.
- [x] Owner chose the **existing business WhatsApp number** for the OpenWA session.
- [x] OpenWA transport implemented and verified with synthetic/fake-server tests: signed webhook, normalization, outbound send, media fetch, delivery acknowledgements, and full PostgreSQL/worker flow.
- [ ] Pending VPS setup (never committed): `OPENWA_BASE_URL`, `OPENWA_API_KEY`, `OPENWA_SESSION_ID`, `OPENWA_WEBHOOK_SECRET`; link the session and register `https://<domain>/webhooks/openwa`.
- **Risk accepted:** OpenWA is an unofficial WhatsApp Web/Baileys gateway. Account restriction or a permanent ban is possible; a dedicated number is normally recommended. The owner was informed and selected the existing business number.
- Approver: owner | Date: 2026-11-22

## P0.2 — Sensitive-media policy gate (WAIVED BY OWNER)

- [x] **Waived by owner (2026-11-21):** Written Meta policy clarification/exception removed as a build and launch blocker.
- [x] `DIRECT_SENSITIVE_MEDIA_ENABLED` defaults to `true` (configurable via environment variable).
- Approver: owner | Date: 2026-11-21

## P0.3 — EU privacy, legal and DPIA (NOT APPLICABLE / WAIVED BY OWNER)

- [x] **Waived / Not applicable by owner (2026-11-21):** System operates in Bangladesh; EU GDPR, DPIA screening, EU-only VPS residency, and EU processor transfer gates are removed as build and launch blockers.
- [x] Technical security controls (field/file encryption, HMAC lookups, webhook signature verification, redacted logs) remain active.
- Approver: owner | Date: 2026-11-21

## P0.4 — Business configuration

- [x] Owner approves technical defaults: ISO 3166-1 alpha-3 country codes, `Mukter`/`Own` owner codes, DATABASE.md Sheet header contract, strict NID/visa/parent-TRC rules.
- [ ] Pending concrete deployment values in `.env`: `ADMIN_WA_ALLOWLIST` (real admin WhatsApp number(s)).
- Approver: owner | Date: 2026-11-19

## P0.5 — Google Workspace

- [x] Owner approves dedicated restricted Drive folder structure (`Mukter`, `Own`) and single restricted `Students` tab.
- [ ] Pending concrete deployment values in `.env`: `DRIVE_ROOT_MUKTER`, `DRIVE_ROOT_OWN`, `SHEETS_ID`, `SHEETS_TAB`, and OAuth / Shared Drive credentials.
- Approver: owner | Date: 2026-11-19

## P0.6 — Workload, budget and scanner

- [x] Owner approves operational limits: 15 MB / 15 pages per file, 72-hour reminders, 7-day abandoned-temporary retention, configurable concurrency, native scanner (`clamdscan`/`qpdf`) with configurable `SCANNER_MODE`.
- Approver: owner | Date: 2026-11-19 (updated 2026-11-21)

## P0.7 — VPS and operations

- [x] Owner authorizes VPS deployment preparation in any suitable region (not restricted to EU).
- [ ] Pending concrete deployment values: VPS host/domain, `PUBLIC_BASE_URL`, `BACKUP_DESTINATION`.
- Approver: owner | Date: 2026-11-19 (updated 2026-11-21)
