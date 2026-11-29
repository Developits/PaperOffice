# Messaging-only pilot operations

This is the pilot-specific companion to LIVE_PILOT_SETUP.md and OPENWA_V5_GATEWAY.md. Older generic RUNBOOK.md examples (`npm run backup`, `restore:verify`, legacy OpenWA callbacks/dashboard) are not evidence of deployed pilot automation. Use the commands below for this private Docker deployment.

## Safety and scope

Keep messaging-only mode, the approved developer-only allowlist, native scanner and disabled sensitive intake identical in API/worker/scheduler. No paid processing, Google mutations, public QR/health proxy or new recipients are authorized here. Never print private env files, full docker inspect JSON, QR responses, database contents, or gateway logs into shared reports. Config is outside git under `/home/ubuntu/.config/paperoffice-pilot`; treat OpenWA profile volumes and encryption keys as credentials.

## Operator commands

Run from `/home/ubuntu/projects/PaperOffice` as ubuntu; Python 3 + `cryptography` and existing noninteractive sudo Docker access are required. No privilege grants were added.

```sh
/usr/bin/python3 deploy/pilot-ops.py health
/usr/bin/python3 deploy/pilot-ops.py backup
# Supply the exact encrypted path printed by backup, never the live database name:
/usr/bin/python3 deploy/pilot-ops.py restore-verify /absolute/path/db-TIMESTAMP.aesgcm
```

Health returns JSON and exits 0 healthy, 1 degraded, 2 operational error. Latest snapshot is `/home/ubuntu/.local/state/paperoffice-pilot-ops/status.json` (0600; directory 0700). Checks: all five expected containers running; any configured Docker health status healthy; loopback API `/healthz` has `ok: true`; encrypted backup is under 26 hours old. A stopped/missing service or stale backup is a local alert. No payloads, QR or credentials are retained in this status.

Limitations: process-running is **not** worker/scheduler progress, successful dispatch, linked WhatsApp state, delivery/read receipt, or provider connectivity. Gateway `/health` is deliberately not dumped because it may contain QR data. API `/health` is not its readiness endpoint; use `/healthz`. Docker health failures do not themselves restart running containers. No external email/WhatsApp/page destination was approved or installed, so nobody is notified unless an operator reads status/journal. Add an approved destination and functional heartbeat/queue-age checks before unattended operation. Do not interpret green process checks as end-to-end acceptance.

## Scanner status integration (templates not activated)

[SCHEDULED_SIGNATURE_OPERATIONS.md](SCHEDULED_SIGNATURE_OPERATIONS.md) adds optional local scanner-age aggregation. The messaging-only pilot has no authoritative accepted active scanner snapshot: health explicitly returns scanner disabled / NOT_CONFIGURED without adding a scanner requirement. An approved scanner-deployment attestation opts into fail-closed freshness checks; warning, expiry, invalid or status older than 15 minutes degrades health. Existing health/backup activation above is unchanged; the new signature units are **not installed or enabled**. Local journal is not delivered external alerting.

## Backup and recovery

`backup` executes read-only `pg_dump -Fc --no-owner --no-acl` using credentials expanded inside the existing postgres container. Dump bytes stay in process memory and are encrypted with AES-256-GCM (authenticated format header) before a unique 0600 file is written. Key: `~/.local/state/paperoffice-pilot-ops/backup.key`, 0600. Preserve this key securely and separately from backups; never regenerate it for existing archives. This implementation buffers the dump in RAM and is intended for the small pilot DB, not a growing production database.

`restore-verify` authenticates/decrypts the archive, creates a uniquely named disposable container from the **same image ID** as pilot postgres, with no network, no published ports, no restart, 384 MiB memory / 0.5 CPU limits and a 512 MiB tmpfs data directory. It restores into database `verify` using `pg_restore --exit-on-error`, then counts every restored public table. Finally it removes the disposable container and volumes even on restore failure. It never accepts a live restore target. If interrupted by host loss/SIGKILL, inspect only containers prefixed `paperoffice-restore-drill-` and remove that exact disposable target after verification; never use broad prune commands.

Restore verification proves authenticated backup readability and SQL/data loadability, not app-level reconciliation or source/target equality while live writes continue. Dumps include encrypted application fields, **not** their decryption keys, staged files, PostgreSQL roles, runtime config, or OpenWA session/profile. Capture those separately during an approved maintenance procedure; an active browser profile copy is not a verified consistent session backup. Protect all copies; do not put secrets in git. No off-host destination or retention policy was installed; same-host backup is not disaster recovery. Until an approved encrypted off-host destination exists, document this gap. Review capacity and prune only explicitly selected old archives after validating newer recovery copies; no automatic deletion is implemented.

For an actual recovery: coordinate stopping worker/scheduler and inbound dispatch, preserve a fresh backup and current volumes/config, restore into a **new** isolated deployment, supply the matching field/storage keys, validate message/outbox state and developer allowlist, inspect uncertain sends manually, and obtain approval before switching traffic or resuming workers. Never replay UNKNOWN sends blindly. Do not run pg_restore against live pilot postgres. Paid processing remains disabled throughout.

## Scheduling — activated after parent review

Parent activation verified at 2026-11-26 08:21 UTC: both timers installed and enabled; manual execution of both exact services returned Result=success and ExecMainStatus=0. Readback listed the next health and daily backup runs. All seven local health checks passed. Earlier statements below describe the initial tooling-only stage; activation supersedes their uninstalled status. External notifications remain unconfigured.

Four templates exist under deploy/: `pilot-ops.service`, `pilot-ops.timer`, `pilot-backup.service`, `pilot-backup.timer`. Health runs every minute after a two-minute boot delay; backup daily at 02:30 UTC plus up to five minutes jitter, catching up missed calendar runs. They use ubuntu, private umask, fixed absolute paths and existing `sudo -n docker` access. Health failures are journal/systemd failed-unit state only; no outbound alert. Backup success does not automatically imply restore success: run restore drills manually at least weekly and after migrations, recording sanitized results.

After parent/operator review and approval only:

```sh
sudo install -m 0644 deploy/pilot-ops.service deploy/pilot-ops.timer \
  deploy/pilot-backup.service deploy/pilot-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pilot-ops.timer pilot-backup.timer
systemctl list-timers pilot-ops.timer pilot-backup.timer --no-pager
# Verify exact installed units and an actual triggered result; do not assume copy=activation.
sudo systemctl start pilot-ops.service pilot-backup.service
systemctl status pilot-ops.service pilot-backup.service --no-pager
journalctl -u pilot-ops.service -u pilot-backup.service --since today --no-pager
```

Both timers are installed/enabled as recorded above. If rollback is needed, disable/stop **only these timers**; preserve backup files/key. Never disable Docker as a rollback.

## Automatic startup and restart policy review

Controlled recovery verified at 2026-11-26 09:03 UTC: scheduler/worker/API were stopped after confirming no pending jobs or UNKNOWN outbox rows; the existing gateway container was restarted without recreation or profile/config changes. It recovered from AUTHENTICATING to connected=true, READY, exposureSafe=true, runtimeBridgeReady=true and bridge_ready without QR/relink. Both authenticated browser phone/LID mapping directions were independently rechecked before restarting API/worker/scheduler. All five services are running. Gateway policy was then changed from `no` to `unless-stopped` and read back; all five now use `unless-stopped`. Docker and both ops timers are enabled and active. No host reboot or Docker-daemon restart was performed; boot recovery is **not tested**. `unless-stopped` does not recover manually stopped containers on reboot, and Docker health failures alone do not restart a running unhealthy gateway.

The protected binding is pinned to the configured logical OPENWA_SESSION_ID, **not** to browserContextId/documentId/runtimeId. Installed provider source generates fresh runtime generation tokens; all three changed during this ordinary same-profile restart. Plugin webhookId also changes per init and is not session identity. No binding was renewed or edited. Existing provider mapping survived and was reverified; do not confuse new runtime generation with relinking, or assume the logical session label proves account continuity. Before any profile replacement, relink, account switch or session-name change, stop consumers and remove/reverify the operator binding; reusing the same label for a different account is not automatically detected. Changed-session webhook rejection remains covered by the existing binding route tests. Automatic restart policy is process recovery only, not an autonomous identity-attestation gate. Preserve profile volume `paperoffice-openwa-profile-fixed`, protected config and all key mounts.

Pre/post drill: inbound_messages=6, contacts=1, outbox=5, all SENT attempt_count=1; pgboss.job=6 all completed. These counts already exceeded the earlier one-message report before the drill because fresh developer traffic had arrived. Counts and an ordered outbox ID/state/attempt/provider-ID fingerprint were unchanged throughout restart. All five existing provider messages were subsequently read back exactly, fromMe=true, approved recipient=true, ack=3; this is provider read-ack evidence, not a newly initiated delivery test. No sends/retries/replays were initiated by the drill. Fresh post-restart inbound/outbound remains untested until an approved message arrives.

Fresh encrypted backup: `/home/ubuntu/.local/state/paperoffice-pilot-ops/db-20261126T085927Z-b0bb08.aesgcm` (130425 bytes). Exact read-only live state queries and sanitized snapshots are in `/home/ubuntu/.hermes/cache/scratch/po-restart-state.py` and `po-restart-{before,gateway,after}.json`; provider readback helper is `po-restart-provider.py`. Final evidence: `/home/ubuntu/.hermes/cache/scratch/paperoffice-restart-recovery-evidence.json`. No application code changes were needed; existing binding tests passed 12/12. Preserve dirty repository changes.

## Recorded verification (2026-11-26 UTC)

- Available resources before drill: 2096 MiB available RAM, 25 GiB free disk.
- Actual encrypted backup: `/home/ubuntu/.local/state/paperoffice-pilot-ops/db-20261126T081644Z-1657c9.aesgcm`, 125861 bytes, 0600.
- Actual isolated restore exited 0: 30 public tables read, 7 total rows; no network; disposable container removed. No live restore or service restart.
- Tampered archive rejected with sanitized `InvalidTag`, exit 2, before disposable DB creation.
- Forced zero-hour backup freshness threshold returned degraded exit 1. Normal health then returned exit 0 with all seven checks true at `2026-11-26T08:17:29.236675+00:00`. Worker/scheduler were running at that read, managed by the parallel application work, not this script.
- Key/archive/status modes 0600, private state directory 0700; script 0700.
- `systemd-analyze verify` accepted all four templates; only unrelated existing xfs CPUAccounting deprecation warnings appeared. Templates were not installed/enabled.

Remaining acceptance gaps: approved external alert destination; off-host encrypted backups and separately escrowed keys; worker/scheduler progress monitoring; app-level recovery reconciliation; fresh post-restart messaging; coordinated host boot test. Timers are activated and same-profile container restart/session recovery is verified above. This is not a claim of complete unattended reliability.
