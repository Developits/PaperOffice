# Hardened gateway offline gate — route/lifetime fixes verified; NO deployment approval

## Independent final disposition — 2026-11-27

[Final developer review](OPENWA_FINAL_DEVELOPER_REVIEW.md) independently verified both exact image handles, installed helper hashes and the 20-case native evidence, and reran the exact-image gateway matrix: **11 passed/0 failed**, exit0. Offline gates PASS; requesting a bounded developer approval is appropriate with explicit root/unsandboxed-Chromium, unknown OS-CVE and whole-listener availability risk acceptance. No deployment approval is implied. Exact pilot launch/queue/resource checks and a cryptographically verified immutable equal daemon/client signature snapshot remain execution hold points during an approved window. See that review for concrete risk disposition, approval question and rollback; it supersedes the generic “independent review missing” blocker below, not live WhatsApp/CDN acceptance.

## Encoded/absolute request-target admission repair — 2026-11-27

- Fixed confirmed raw-prefix bypass by gating **the entire Node HTTP listener**, without parsing/trusting request.url. Health/QR/dashboard/non-API requests now share the single slot and 10000ms lifetime too; they can receive429 while busy. Exact API original-version/hash and exact-once patch guards remain unchanged. Non-decrypt side effects are not cancelled/rolled back by the deadline.
- Rebuilt offline gateway: `sha256:1cea04067529d328df5b1e6643fff17b793b15d6e9044ae8c8c9aa57308c032b` (same local RepoDigest); supersedes vulnerable `e137b73a85c622562aa84eb2b525626dfc4a415a55acaf13e5f309f222aade52`. Corrected ordinary worker readback: `sha256:6ca19ee0ad8a4e4f1511af591e343a89262737a72b93551e039f73c75ce06a0a`.
- Real installed-server RED: encoded and raw absolute-form sendText first responses paused, canonical competitor returned200 instead of429. Both real native decrypt variants independently returned500 instead of gateway429 while upstream stalled (absolute-form rerun alone avoids cross-test old-helper retention). GREEN: **11/11** first image group = existing7 plus4 new regressions. Encoded/absolute decrypt each proves authenticated TLS/native Client/schema, upstream disconnect cancellation, inherited deadline/socket closure, paused15MiB DataURL admission429, and deadline recovery before receiver destruction. Contract smoke passed; relay/profile/state group **8pass/1 optional skip**.
- Fresh unchanged general offline harness exit0: typecheck/lint/build, **244unit/170integration/2e2e**. Fresh corrected-route full native worker exit0: **20cases**, real ClamAV/PDF/image/encrypted staging, EICAR/invalid/quota/consent/replay/outage/deadline checks. Available1740492KiB >= unchanged1550000KiB floor; scanner peak1106616320bytes. Exact current same-owner Hermes coding LSP identities983765/983777/983778/983791 verified before approved termination; all exited. No services stopped. Evidence readback cleanupVerified=true, pilotTouched=false, pilotIdsAndStartTimesUnchanged=true. This supersedes the latest memory blocker **for this executed corrected-worker gate**, not a real WhatsApp/CDN test or combined gateway/native topology.
- Exact rebuilt image audit readback: cached dependency-layer npm vulnerabilities{} / all severity counts0, all OpenWA packages5.14.1. No fresh registry audit, OS/Chromium audit or sandbox-risk acceptance. Installed lifetime helper SHA256 `b61bcc4386e5659516a961199945cbb62fc6a9c8584516a7f625f37f2c0da809`; installed API/decrypt artifact hashes otherwise unchanged.
- Logs/evidence under `/home/ubuntu/.hermes/cache/scratch/`: `po-path-{red,absolute-red,build,green,full-harness,full-native}.log`, `po-path-audit-contract.json`, `po-path-full-native.json`. Image tests network-none/read-only/nonroot with source-only and synthetic TLS mounts. Native harness uses disposable resources, no pilot DB.
- **Remaining approval blockers:** independent review of this exact patch/image and whole-listener availability tradeoff; separate container-root/Chromium-no-sandbox and OS/Chromium risk review; reviewed exact deployment/scanner signature snapshot/rollback plan. Actual WhatsApp/CDN compatibility remains unproven and requires separately approved developer-only staging and one harmless actual attachment. No deployment/restart/send/session/config/secret access, paid/Google/ledger/pricing work, OpenCode or commit. P2.6/P5.6/P6.4/P6.8 remain open.


## Previous candidate/build (historical; superseded above)

Tag `paperoffice-openwa:5.14.1-hardened-offline`.
Image ID `sha256:e137b73a85c622562aa84eb2b525626dfc4a415a55acaf13e5f309f222aade52`.
Local Docker RepoDigest `paperoffice-openwa@sha256:e137b73a85c622562aa84eb2b525626dfc4a415a55acaf13e5f309f222aade52`; not a pushed registry publication.
Supersedes earlier offline candidate `sha256:04aeea8d1dd6d7f15e0f12cd384cb65fb62afb46f4785113a9cb814a707ed4ee`.

```
sudo -n docker build --network none --memory=512m -t paperoffice-openwa:5.14.1-hardened-offline deploy/openwa
```

Build log `/home/ubuntu/.hermes/cache/scratch/po-gateway-lifetime-build.log`. Dependency installation, OS packages and saved npm audit layers were unchanged and cached; **no fresh registry/advisory-database query** occurred. New decrypt helper and API listener patch executed during this build. Exact image inspect/readback succeeded after build. No browser/WhatsApp/session process started.

## Both decisive blockers closed offline

### Actual installed media contract, not guessed routes or provider stubs

`OpenWaDeveloperMediaProvider` now calls authenticated GET `/api/messages/get?messageId=...`, then POST `/api/media/decrypt` with `{message:<complete native lookup result>}`. Existing authenticated ID/chat binding, metadata64KiB ceiling, canonical base64/15MiB ceiling, no retries/redirects and shared application deadline remain. The provider already forwarded the complete object; it must not collapse it to `{id}`.

`deploy/openwa/media-api.test.cjs` loads the **actual application TypeScript adapter** using the existing read-only tsx toolchain. It starts the actual installed ApiServer and native `@open-wa/client` Client; the only browser substitution is a synthetic `transport.evaluate` returning a complete Message. Native lookup and native mediaMethods/decrypt are not replaced. Installed API Message validation runs; partial `{id}` yields400, complete native schema succeeds. Native Client invokes patched actual decrypt, upstream CBC/MAC verifies the synthetic ciphertext, real HTTPS/TLS transport verifies fixture hostname/CA, and exact original plaintext returns through the JSON-wrapped DataURL to the application adapter.

RED adapter route mismatch is saved in `po-api-contract-red.log`. The lower-level application/worker fixtures were corrected to canonical routes and complete required Message fields; those fixtures remain component tests, **not installed-schema proof**. The decisive installed regression is the image test above. Runtime worker image has not been rebuilt in this gateway slice and must receive corrected source before any approved activation.

### Admission through JSON response lifetime, cancellation and total deadline

`api-lifetime-patch.mjs` refuses any API version except5.14.1 and any original CJS artifact except SHA256 `ddb7e5c35d8883fbf88d211be290bb3f4e5c3fe086ba985b9fa04ec6c0b24ac4`. This package maps both import/require to **one CJS artifact**; there is no separate API ESM artifact. Exact-once listener marker is also required. Existing decrypt CJS/ESM original-hash guards remain unchanged.

At the actual Node HTTP→Hono listener, `api-lifetime.cjs` now admits one process-wide request across the entire listener, holds capacity until response finish/close, rejects competing requests immediately429 with no work queue, and destroys the response after a fixed **10000ms total lifetime**. The deadline includes input/handler/serialization/response transfer, rather than resetting after decryption. AsyncLocalStorage carries an AbortSignal and remaining absolute budget to the actual decrypt helper in either module format; explicit helper signals are combined rather than overwritten. Client disconnect aborts upstream TLS/body work; response finish/close releases admission. Downloader errors still clear chunks and destroy upstream sockets. Upstream authentication/crypto,15MiB decoded/wire limits, identity encoding, exact CDN hostname, redirect/retry denial and cross-format decrypt slot remain intact.

The admission now intentionally covers **all listener requests**, including encoded/absolute targets, aliases, ordinary API methods and non-API endpoints, rather than trusting caller-selected raw route prefixes. This conservative compatibility tradeoff serializes ordinary API commands too. Deadline/disconnect propagation is proven for decrypt, **not cancellation or rollback of non-decrypt side effects**. CPU-bound CBC/JSON steps are size-bounded but a Node timer is not a hard real-time CPU interrupt. Requests that already completed a side effect are not safe to retry merely because their response was closed.

Original `api-lifetime.test.cjs` RED: first paused20MiB synthetic DataURL-shaped common JSON response permitted second200, expected429 (`po-gateway-lifetime-red2.log`). It now passes unchanged. Additional actual API→Client→decrypt→TLS test proves:

- competing request429 while first upstream body is stalled;
- disconnect during real downloader closes the upstream socket and successful recovery follows;
- fixed total deadline closes the actual downloader socket; recovery succeeds;
- actual15MiB plaintext decrypt/DataURL JSON response with paused consumer retains admission429;
- paused JSON response deadline releases capacity and permits a successful recovery request **before the slow client is destroyed**.

`po-api-cancel-red.log` records the old image returning500 on busy-helper rejection instead of gateway429. Patch guard tests exercise unknown version/hash and already-patched artifacts without mutation. Build success exercises the recognized original hashes; no manual mutation of a linked gateway occurred.

## Exact npm/dependency evidence

Pins remain `@open-wa/decrypt@5.14.1`, `image-size=2.0.3` (GHSA-w3rx-r6r6-pgpr includes versions through2.0.2). Actual dependency tests exercise image-size buffer dimensions, datauri4.1.0 parser bytes, real datauri/css dimensions and malformed zero-length ICNS rejection. No global-unreachability claim.

Exact rebuilt `/opt/openwa/npm-audit.json` readback: vulnerabilities `{}`, info/low/moderate/high/critical/total all **0**. Saved audit, installed api/client/schema/decrypt/wa-automate5.14.1, registered routes/aliases and patched artifact hashes are in `/home/ubuntu/.hermes/cache/scratch/po-gateway-lifetime-audit-contract.json`. This is the cached npm audit for the unchanged dependency layer, **not a new audit-service query or OS/Chromium CVE audit**. Prior install warnings for unapproved scripts `@openuidev/lang-core@1.2.0` and `ffmpeg-static@5.3.0` remain outside browser/session-sync acceptance.

## Reproducible verification and results

All gateway tests used disposable `docker run --rm --network none --read-only --memory 512m --cpus 1 --pids-limit 64 --cap-drop ALL --security-opt no-new-privileges --ulimit fsize=134217728:134217728`, tmpfs `/tmp:rw,noexec,nosuid,size=32m`, host100s wall limit. Source-only mounts: repository `deploy/openwa`→`/opt/openwa/checks:ro`, `src`→`/app/src:ro`, `node_modules`→`/app/node_modules:ro`, `package.json`→`/app/package.json:ro`, and scratch `po-gateway-tls`→`/tls:ro`. Entrypoint shell runs `env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp TMPDIR=/tmp OPENWA_SESSION_ID=synthetic OPENWA_API_KEY=synthetic OPENWA_PLUGIN_SECRET=synthetic`. No live configuration, credentials, database or session volume mounted.

Inside exact built image:

```
node --test --test-concurrency=1 /opt/openwa/checks/dependency-contract.test.cjs /opt/openwa/checks/decrypt-download.test.cjs /opt/openwa/checks/tls-download.test.cjs /opt/openwa/checks/api-lifetime.test.cjs /opt/openwa/checks/media-api.test.cjs /opt/openwa/checks/api-path-regression.test.cjs /opt/openwa/checks/api-patch-guards.test.mjs
node /opt/openwa/checks/contract-smoke.mjs
node --test /opt/openwa/checks/relay.test.mjs /opt/openwa/checks/state-bridge-patch.test.mjs /opt/openwa/checks/persistent-profile-patch.test.mjs
```

**7/7** first group; installed sendText/config/QR plus actual webhook→HMAC relay smoke passes; **8 additional pass/1 optional installed-asset skip**. Exit0. Final image test log `/home/ubuntu/.hermes/cache/scratch/po-gateway-lifetime-offline-final.log`. Separate initial GREEN log `po-api-lifetime-green.log`.

Decrypt checks retain CJS/ESM15MiB boundary, authenticated CBC/MAC tamper/truncation, raw/body budgets, oversized length/chunk stream, compression/redirect/no-retry, stalled headers/body socket closure, abort and cross-format busy/recovery. Real synthetic TLS success checks identity encoding/Origin/Referer; wrong hostname and untrusted CA fail; redirect makes one request. TLS uses injected loopback address/port and an explicit fixture CA, never disabled verification or an HTTP replacement in the TLS/API test.

Fresh unchanged `python3 deploy/native-scanner/verify-checks.py` exited0: typecheck/lint/build, **244 unit /170 integration /2e2e**. Exact log `/home/ubuntu/.hermes/cache/scratch/po-gateway-lifetime-full-harness.log`. Dedicated disposable PG17 and application sandbox cleaned up by harness. Known unrelated passing retired transport `TypeError: pool.query is not a function` remains visible. `git diff --check` passed. General harness does not substitute for the installed gateway tests above or full native scanner acceptance.

## Remaining gates and approval scope

1. **Actual CDN compatibility needs validation.** Exact `mmg.whatsapp.net` allowlist rejects other hosts/ports and redirects. Synthetic TLS proves no real CDN host inventory, URL lifetime or redirect requirement. Do not probe live metadata or weaken to wildcard hosts. The smallest useful live acceptance is **one harmless synthetic PDF/image sent by the already approved developer**, only under separate explicit approval after the prerequisites below.
2. **Parent independent security review remains outstanding.** Review source/build/evidence, broad API serialization tradeoff and unchanged deployment controls. Broader session-sync missing-zstd issue, browser launch and OS/Chromium CVEs are unverified, not silently accepted by npm0.
3. **Fresh corrected-worker full native20 acceptance passed**, as recorded above, after approved coding-LSP-only cleanup. Historical image-only `/bin/true` AV is still not ClamAV evidence. Future runs still require the unchanged memory floor.
4. Corrected ordinary worker image is rebuilt and full-native20 verified (exact ID above); neither candidate is approved for deployment. Actual controlled developer-staging activation, native snapshot attestation and real signed media lookup/decrypt are separate from offline gateway success. Connected OCR/AI/Google acceptance remains separately gated.

Only after parent review and native prerequisites, request owner approval for exact **developer-staging-only** candidate gateway + corrected worker + accepted scanner/snapshot deployment and one harmless developer attachment. Record exact candidate/prior image identities and launch/volume references, loopback bindings and current accepted signature attestation before activation. Preserve explicit developer allowlist, consent/identity checks, native quotas/scanning and encrypted staging; **OCR/AI/Drive/Sheets and general student intake stay disabled**, no paid authority or ledger/pricing changes. Do not interpret this document as approval or claim the CDN already works.

Rollback requires separately approved restoration of the recorded prior images/configuration with media mode disabled and messaging-only/developer restrictions retained; verify restored exact identities and loopback-only bindings. Never delete profile/session volumes or relink as rollback. This is a rollback contract, not an executed live rollback or invented launch command.

No live configuration/secret/session access or change, deployment, restart, linking, send, intake activation, paid call, Google write, ledger/pricing work, OpenCode, commit or push occurred. Existing dirty changes preserved; pilot untouched.
