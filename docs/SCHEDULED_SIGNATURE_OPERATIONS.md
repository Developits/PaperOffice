# Scheduled signature operations — uninstalled templates

## Scope and current truth

The live pilot is messaging-only. **There is no authoritative accepted active scanner snapshot yet.** No deployment attestation is created by this change. A missing attestation returns `invalid`, `reason: NOT_CONFIGURED`, exit 3; it must not be replaced with `/var/lib/clamav` or the updater's `current` pointer. Pilot health reports scanner `enabled: false`, `NOT_CONFIGURED` without adding a scanner requirement to messaging health. Once explicitly configured, warning/expired/invalid or a missed monitor run degrades pilot health.

`deploy/native-scanner/signature_ops.py` is the actual scheduled oneshot. It emits sanitized JSON for journal observation, writes an atomic 0600 status under a 0700 directory, serializes independent invocations with nonblocking flock, and records previous state/transition (including recovery). Fresh/warning/expired/invalid exits remain 0/1/2/3. Output/lock failures exit 3 with generic `LOCAL_IO_OR_LOCK_FAILURE`; no traceback, paths, environment, header or credentials enter stdout. A failed write cannot refresh old status: aggregation rejects observations older than 900 seconds, future timestamps and changed attestation. Local journal/failed-unit state is **not external alert delivery**.

Default status: `/home/ubuntu/.local/state/paperoffice-signatures/status.json`.
Default attestation: `/home/ubuntu/.config/paperoffice-pilot/scanner-deployment.json`.
Only after separately approved coordinated daemon/client recreation and native acceptance, record a private regular JSON file with exactly these fields:

```json
{"daemon_snapshot":"/absolute/immutable/accepted/snapshot","client_snapshot":"/absolute/immutable/accepted/snapshot","accepted_deployment":true}
```

The paths must be equal, absolute, nonsymlink trusted directories, with no write bits on snapshot or selected daily header. `daily.cld` takes precedence and an invalid preferred file never falls back to CVD. This is operator attestation, not automatic Docker mount inspection or loaded-engine proof. Operators must invalidate/remove the attestation before deployment changes; unchanged attestation cannot detect out-of-band container changes. Do not claim an arbitrary fresh host header proves deployed readiness.

## Update handoff — deliberately separate

`signature-prepare.service` is **manual only**, with no timer. It invokes the existing offline `signature_update.py prepare STORE SOURCE` against fixed candidate and store paths. It verifies all three signed CVDs with both sigtool verification and archive checks; it never fetches, promotes, switches deployed mounts or reloads the daemon. Candidate acquisition, certificates and trusted local source require owner review; no network permission follows from this template. It does not write host signatures.

Preparation output supplies a snapshot ID. Review it, then use the existing explicitly approved `signature_update.py promote STORE EXACT_ID` workflow if on-disk selection is desired. Selection is not deployment. Coordinate daemon/client recreation with one concrete snapshot, verify harmless PDF/PNG and EICAR, then record the accepted attestation. Keep the old still-fresh snapshot for coordinated rollback. See CONTROLLED_SIGNATURE_UPDATES.md and PACKAGED_NATIVE_SCANNER.md. No automatic promotion/reload/restart is implemented.

## Commands requiring separate owner approval — NOT executed

From `/home/ubuntu/projects/PaperOffice`:

```sh
install -d -m 0700 /home/ubuntu/.local/state/paperoffice-signatures
# For optional manual candidate preparation only:
install -d -m 0700 /home/ubuntu/.local/state/paperoffice-signature-store
install -d -m 0700 /home/ubuntu/.local/share/paperoffice-signature-candidate
sudo install -m 0644 deploy/signature-monitor.service deploy/signature-monitor.timer \
  deploy/signature-prepare.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now signature-monitor.timer
sudo systemctl start signature-monitor.service
systemctl list-timers signature-monitor.timer --no-pager
systemctl show signature-monitor.service -p Result -p ExecMainStatus
journalctl -u signature-monitor.service --since today --no-pager
# Only after approved local signed candidate files have been supplied:
sudo systemctl start signature-prepare.service
```

Monitor runs five minutes apart after a three-minute boot delay. Missing configuration intentionally fails the service; that is expected until scanner acceptance, not permission to enable attachments. Unit hardening includes private network, read-only home/system, restricted writable state, umask, CPU/memory/PID/time limits. Roll back scheduling only with `sudo systemctl disable --now signature-monitor.timer`; retain status, candidates and snapshots. Do not stop Docker/pilot to roll back these templates.

## Actual checks

TDD fresh/unconfigured CLI initially failed exit 2 instead of 3 because entrypoint was absent. Mutable header test then failed `fresh != invalid`; messaging health test failed missing `scanner` before integration. Tests invoke real Python subprocesses with scratch synthetic headers, covering fresh → warning → expired → fresh, stale observation, independent-process locking, unsafe state permissions and writable header denial. Existing offline updater tests retain their separate cryptographic-orchestration scope; no new real sigtool/daemon acceptance is claimed.

Executed: Python signature suite **34 tests passed**; `systemd-analyze verify` all three new units (only unrelated existing xfs CPUAccounting warnings); TypeScript typecheck, lint, scratch-output build; unit regression **24 files / 184 tests passed**; `git diff --check`. No integration/live DB truncation, native parser execution, paid calls, Google writes, host signature writes, unit installation/activation, pilot restart, external alerts, commit or push. No memory floor changes.

Next: durable **€5 pre-paid OCR/AI financial reservations and reconciliation**. External notification destination, actual accepted scanner deployment/attestation, schedule activation, boot/load acceptance and live intake remain separately gated.
