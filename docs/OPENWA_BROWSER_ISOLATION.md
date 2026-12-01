# OpenWA browser/container isolation — offline evidence (2026-11-27; updated 2026-11-30)

## Update 2026-11-30 — Pillar 1 sandboxed Chromium + unsafe-args removal VERIFIED offline

- **Rebuilt offline image:** `paperoffice-openwa:5.14.1-sandboxed-offline` (`sha256:81dd2793b7b6387dc1020e2d48add85f7989dff2b5cb06907c3a55744dc6c8fc`) via `deploy/openwa/Dockerfile.sandboxed-offline` (and updated `deploy/openwa/Dockerfile`), adding `deploy/openwa/browser-args-patch.mjs` (version/SHA-256-guarded) to strip all 6 unsafe upstream Chromium flags (`--disable-site-isolation-trials`, `--ignore-certificate-errors`, `--ignore-certificate-errors-spki-list`, `--ignore-certifcate-errors`, `--ignore-certifcate-errors-spki-list`, `--disable-features=site-per-process`) from `@open-wa/core` CJS & ESM.
- **Narrow AppArmor + seccomp profiles:** Installed `deploy/openwa/apparmor-paperoffice-openwa` (`/etc/apparmor.d/paperoffice-openwa`, `apparmor_parser -r -W`) and `deploy/openwa/seccomp-paperoffice-openwa.json` scoped strictly to `paperoffice-openwa`. `kernel.apparmor_restrict_unprivileged_userns` remains `1` on the host. Keeps `UID 20002`, `CapEff=0`, `NoNewPrivs=1`, `read-only` rootfs, `cap-drop ALL`, `network-none`, `deny mount/umount/pivot_root`, and bounded `noexec/nosuid/nodev` tmpfs.
- **Real sandboxed Chromium proof (`python3 deploy/openwa/verify-isolation.py`):** exit **0**; `isolation-contract.test.mjs` **2/2** pass; containment checks pass; Puppeteer launched `/usr/bin/chromium` **without** `--no-sandbox` and `chrome://sandbox` reported `Layer 1 Sandbox: Namespace`, `PID namespaces: Yes`, `Network namespaces: Yes`, `Seccomp-BPF sandbox: Yes`, `You are adequately sandboxed.`.
- **Gateway regression matrix:** **10/11** passed on `sha256:81dd2793b7b6387dc1020e2d48add85f7989dff2b5cb06907c3a55744dc6c8fc` (`dependency-contract`, `decrypt-download`, `api-lifetime`, `media-api`, `api-patch-guards`, `api-path-regression`); `tls-download.test.cjs` was not given its separate dual-cert `/tls` fixture. Live pilot containers remained untouched throughout.
- **Remaining:** operational network/relay migration, persistent UID-20002 profile migration, and Pillar 2 (`P2.6` live developer attachment + ClamAV).

## Decision: HOLD, not deployable (historical 2026-11-27)

Owner selected **harden isolation first; do not deploy**. This supersedes the earlier review's proposed acceptance of root/unsandboxed Chromium. Container controls are implemented and tested; **sandbox-required real Chromium exits 1: `No usable sandbox!`**. No `--no-sandbox` fallback, privileged container, SYS_ADMIN, unconfined seccomp/AppArmor, host sysctl change or live configuration change was used. Successful containment-check exit means the expected fail-closed browser block was verified, **not** successful browser startup or sandbox state acceptance.

## Artifact and change scope

- Local image/tag: `paperoffice-openwa:5.14.1-isolation-offline`.
- Exact image ID and local RepoDigest: `sha256:c893f306aca81a28e12a69eeff2ea88f1eba0e16d047decf455baf353d9908a3` / `paperoffice-openwa@sha256:c893f306aca81a28e12a69eeff2ea88f1eba0e16d047decf455baf353d9908a3`. Not a registry publication.
- Dockerfile creates dedicated UID/GID **20002:20002**, no login shell, HOME=/data, tmp/cache/config under /tmp. Image defaults to that user. Existing API/decrypt/profile/bridge patches remain intact. Application config no longer requests either sandbox-disabling flag.
- `deploy/openwa/compose.isolation-offline.yaml` is **inactive, profile=offline-check**, exact image pinned, network-none/no ports, read-only, cap-drop ALL, no-new-privileges, 512MiB/1CPU/64PIDs, 128MiB fsize ceiling, 64MiB shm; only bounded tmpfs /data128MiB and /tmp32MiB, noexec/nosuid/nodev, UID20002 mode0700. It mounts only the synthetic containment-check source, not repository/session/secrets/socket. Never use this ephemeral /data for a linked account.
- `verify-isolation.py` repeats the bounded disposable check with a unique container and finally cleanup. No account/session mount. Tests use only about:blank and synthetic loopback; WA external networking is impossible.

Build executed (cached OS/npm install layers; no external access):

```
sudo -n docker build --network none --memory=512m -t paperoffice-openwa:5.14.1-isolation-offline deploy/openwa
python3 deploy/openwa/verify-isolation.py
sudo -n docker compose -f deploy/openwa/compose.isolation-offline.yaml --profile offline-check config --quiet
```

Compose was validated only, never started. The verifier used direct docker run with equivalent restrictions. Build log: `/home/ubuntu/.hermes/cache/scratch/po-isolation-build.log`; final containment log: `po-isolation-containment-final.log` in the same directory.

## Fresh verification

1. **RED→GREEN:** new isolation-contract test initially failed because Dockerfile lacked USER20002. After implementation it passes and asserts config has no sandbox-disabling args.
2. Runtime readback proves actual UID20002, CapEff=0, NoNewPrivs=1, seccomp mode2; writes into /etc and /opt/openwa denied; mount and unshare denied; synthetic writes/readback in /data and /tmp pass. statfs plus /proc/mounts asserts bounded tmpfs sizes and noexec/nosuid/nodev flags. No Docker socket. Only network interface `lo`; private/link-local/public synthetic connection attempts fail while a local synthetic server succeeds. This is network-none containment, **not an operational WA egress policy**. Failed connects alone do not prove a future bridge firewall.
3. Real `/usr/bin/chromium --headless --disable-gpu --no-first-run --user-data-dir=/data/browser --dump-dom about:blank` fails sandbox initialization (exit1). No renderer / chrome://sandbox success is asserted. No account data was present.
4. Fresh exact-image existing seven-file gateway matrix from OPENWA_HARDENED_OFFLINE_GATE.md, with the same source-only src/toolchain/package and synthetic TLS mounts, now default UID20002 and additional /data128MiB tmpfs: **11 passed, 0 failed/skipped**, 77.225s. Actual installed API/native Client/schema/decrypt/TLS, cancellation/deadline/recovery and normalized targets remain verified. Contract smoke passed; relay/bridge/profile group **8 pass, 1 optional skip**. Log: `/home/ubuntu/.hermes/cache/scratch/po-isolation-regressions.log`. No full application/native-worker rerun: no worker/adapter/scanner sources or worker image changed. Prior native20 evidence remains prior evidence, not fresh execution.
5. Exact-image installed helper readback unchanged: api-lifetime.cjs `b61bcc4386e5659516a961199945cbb62fc6a9c8584516a7f625f37f2c0da809`; decrypt-download.cjs `365a4a0c20537fecd7093f7cfaf2d1440b731266b805fe95384e1845f5a87de4`. Compose config and git diff --check exit0.

## Observed host constraints and required owner choice

Host kernel `7.0.0-44-generic`; unprivileged_userns_clone=1, user.max_user_namespaces=11847, **kernel.apparmor_restrict_unprivileged_userns=1**. Docker reports AppArmor plus built-in seccomp and cgroup namespaces. Host `unshare -Ur true` fails writing uid_map (EPERM); inside the constrained container `unshare -Ur true` fails EPERM. Seccomp mode2 is confirmed. These observations establish that the required namespace operation is unavailable in this posture; they do **not** isolate whether each denial originates in seccomp, AppArmor, outer virtualization policy or a combination. No security policy was relaxed to diagnose it. chromium-sandbox package is absent; adding a setuid helper cannot be assumed to work with no-new-privileges/cap-drop ALL.

**Required host choice:** owner must select a dedicated browser-capable host/VM (or authorize a narrowly scoped, reviewed host AppArmor userns policy and seccomp profile for this dedicated browser service) that permits Chromium's user-namespace sandbox while retaining nonroot/cap-drop ALL/no-new-privileges. Do not globally disable Ubuntu userns protection, use privileged/SYS_ADMIN, or switch to no-sandbox. Re-run a bounded network-none real driver launch and inspect chrome://sandbox for namespace and seccomp-BPF state before approving any session mount. This task does not authorize host policy changes.

Further source review found installed OpenWA core default args include `--ignore-certificate-errors`, `--ignore-certificate-errors-spki-list`, `--disable-site-isolation-trials`, `--disable-features=site-per-process` and misspelled certificate-error equivalents. Removing config's sandbox flags does **not** remove these upstream defaults. Driver-puppeteer uses normal Puppeteer launch and no sandbox fallback was found; its error explicitly requires supported sandbox/nonroot configuration. Before claiming full browser hardening, remove security-weakening upstream defaults with version/hash guarded build patches and effective-launch regressions; config-only empty args is not enough. This residual is not hidden by the passing container test.

## Network/storage migration is not solved by network-none

Current documented pilot binds gateway/API and relay to host loopback via host networking; relay targets host application loopback. This offline spec deliberately has **no host network**, no reachable host loopback, no external egress and no ports. It cannot operate WhatsApp or talk to the current host application. A later separately approved migration needs a dedicated gateway namespace with a narrow authenticated API/relay transport (e.g. reviewed Unix-socket proxy or explicit isolated service network), private-address/metadata/IPv6 egress denials except exact required relay peer, and controlled WA egress. A normal Docker bridge alone is not a private-network deny control. Do not change bind host to 0.0.0.0 or publish QR/health to make it work.

Persistent linked profile storage also needs a quota-enforced dedicated directory/volume owned UID20002; Docker named volumes are not inherently bounded. Review protected backup and ownership migration before attaching it; never recursively chown or replace the live profile from this check. Offline tmpfs bounds are real but intentionally ephemeral, not an accepted persistent profile migration.

## Version evidence and remaining approval gates

Installed Chromium/common `156.0.8078.108-1~deb12u1`; libc6 `2.36-9+deb12u14`, libnss3 `2:3.87.1-1+deb12u4`, libssl3 `3.0.22-1~deb12u2`. No current OS/Chromium advisory database queried; cached npm audit is not browser CVE clearance. Security/version acceptance remains open.

Remaining gates: browser-capable owner-approved host policy; guarded removal of upstream security-weakening args and actual effective driver/sandbox proof; operational private-network/relay/API policy with denial tests; bounded persistent profile/UID migration plan; fresh OS/browser advisory assessment; combined long-lived gateway/scanner resource acceptance; independent review; **new explicit deployment approval**. Scanner snapshot/native acceptance and single real developer attachment/CDN compatibility still need the earlier separate gates. Existing whole-listener 429/lifetime tradeoff remains. No approval to deploy root or unsandboxed Chromium is requested here.

No live service config, restart, deployment, secret/session access, WA linking/sends, paid/Google calls, financial/pricing/ledger modification, OpenCode, commit or push occurred. Preexisting dirty work preserved. P2.6/P5.6/P6.4/P6.8 remain open.
