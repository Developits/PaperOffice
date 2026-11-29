# Messaging-only live pilot implementation plan

**Goal:** Deploy real WhatsApp messaging for the approved developer contact without paid AI, document intake or Google mutations.
**Architecture:** Dedicated PostgreSQL 17 instance; API/worker/scheduler use live transport with explicit disabled provider ports. Host Caddy publishes only the selected authenticated webhook after checks. Gateway remains loopback/private.
**Spec:** docs/LIVE_PILOT_SETUP.md and PRD.md; user approved this deployment stage.

## Constraints
- Business +880******0703; allowlisted developer +880******1149 only.
- No business-number linking or sends until owner scans QR; no mock adapters in deployed live runtime.
- Document intake, OCR/AI and Google writes disabled explicitly; disabled operations throw, never synthesize success.
- No production Google changes and no additional demo writes.
- Dedicated persistent DB, keys and session storage; no developer test DB reuse.

## Tasks
- [ ] TDD explicit messaging-only runtime and fail-closed job guards; maintain existing full-live behavior.
- [ ] Verify official OpenWA API/webhook contracts and build only required compatibility boundary if needed; never deploy unverified adapter assumptions.
- [x] Provision dedicated PostgreSQL 17.12 container `paperoffice-pilot-postgres` with persistent volume, localhost-only port 55440, resource limits and generated private credentials. Apply all five migrations and verify zero applications. Private keys and gateway/admin secrets generated under `/home/ubuntu/.config/paperoffice-pilot` with restrictive permissions; no values printed.
- [ ] Complete private application/gateway service configuration after runtime and upstream contract review.
- [x] Build application image `paperoffice-pilot:local` (`eec89ec3f5ac`) and start dedicated API/worker/scheduler with production/live/messaging-only flags. API binds only 127.0.0.1:3000; DB only 127.0.0.1:55440. Containers run UID1000, read-only rootfs, dropped capabilities, no-new-privileges and resource/log limits. Fresh checks: 151 unit / 78 integration / 2 E2E, lint/typecheck/build passed. Authenticated readiness confirms five migrations; unauthenticated readiness403. Restarted all three processes and verified health200 and zero applications afterward.
- [x] Gateway release review passed for private unlinked startup; set `qrLogSkip:true` before launch, retain private `/qr`. Rebuilt pinned gateway image `170492589762`, reran actual installed API/plugin network-none contract and relay test successfully. Started `paperoffice-openwa-pilot` with fresh persistent session volume, host network and memory/CPU/log limits. Verified gateway 127.0.0.1:8080, relay127.0.0.1:8091, private QR available and unauthenticated relay401. No WhatsApp account linked yet. Known transitive ICNS DoS remains documented; no media integrations enabled.
- [ ] Obtain owner QR scan using private VPS helper `sh /home/ubuntu/paperoffice-link.sh`; verify correct business identity before real developer messaging. Public Caddy remains maintenance503; relay reaches private API directly, so no public webhook is needed for this topology.
- [ ] Request owner QR scan through private access method; test real developer-number messaging after linking.

## Review focus
Missing credentials in messaging-only mode must not trigger fake fallback. Runtime flag misconfiguration must fail closed. Stored jobs may not invoke disabled external providers. Public routes must not expose ops/dashboard/QR. Gateway identity must be resolved without treating LIDs as phone numbers.
