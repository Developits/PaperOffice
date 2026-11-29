# Production Google authentication — keyed VPS handoff (not activated)

## Decision / status

Use the **existing** `loadServiceAccountProvider` in `src/runtime/providers.ts`, not the isolated verification token-file feature. On a VPS without an external identity issuer, WIF cannot presently supply credentials. A dedicated service-account JSON key is a practical bootstrap tradeoff: a stolen key can mint tokens until revoked. Prefer WIF when a trusted issuer becomes available; never reuse a human/Cloud Shell default identity as runtime credentials.

Target: project `clever-rite-515818-b7`, Document AI region `europe-west2`, processor `6b43766029d02cb3`, runtime principal `paperoffice-runtime@clever-rite-515818-b7.iam.gserviceaccount.com`. No processor creation or project substitution. Existing role observations in `SCOPED_CLOUD_NEXT_STEPS.md` are historical, not fresh IAM proof. Review minimum processor/Vertex permissions before activation; do not grant Owner/Editor, key-admin or token-creator to the runtime account.

Service-account auth now singleflights refresh per provider instance, caches only until 60 seconds before declared expiry measured from exchange start, rejects invalid/short expiry, and retries failed refresh on a later caller. It accepts only exact `https://oauth2.googleapis.com/token` and disables redirects. Signing/exchange and JSON-loader failures are sanitized. OAuth exchanges may retry (not paid OCR/AI transmissions). Separate processes/scopes have independent caches. There is no background refresher: the next request refreshes before use. A 401/403 is **not automatically refreshed/replayed** by HTTP transport; operator/job retry is a new operation and every paid attempt still needs a durable reservation. Ambiguous/failed attempts keep their holds.

## Next user step — explicit key-creation approval required

**Nothing in this document was executed against Google or the live VPS.** The next action is for the owner to approve creating one key for the exact runtime principal, then run the following in **Google Cloud Shell**, not in chat. This is a Cloud write and must remain a deliberate user action. No browser download, clipboard JSON, chat attachment, Git storage, or printing token/key contents.

First obtain the VPS SSH host ED25519 fingerprint through a trusted independent channel (OVH console / already trusted administrator). In Cloud Shell, prepopulate a dedicated known-hosts file with that independently verified public host key. `ssh-keyscan` alone is not verification; compare its fingerprint out-of-band before trusting it. Replace `VPS_HOST` and `VPS_ADMIN` below with the approved SSH endpoint/account; use an existing approved SSH identity, not a new unreviewed login.

```sh
set -eu
umask 077
PROJECT=clever-rite-515818-b7
SA=paperoffice-runtime@clever-rite-515818-b7.iam.gserviceaccount.com
VPS_HOST=REPLACE_APPROVED_HOST
VPS_ADMIN=REPLACE_APPROVED_ADMIN
KNOWN_HOSTS="$HOME/.ssh/paperoffice_known_hosts"
# Populate KNOWN_HOSTS with the independently verified host public key FIRST.
test -s "$KNOWN_HOSTS"
chmod 600 "$KNOWN_HOSTS"
KEYDIR=$(mktemp -d "$HOME/paperoffice-runtime-key.XXXXXX")
trap 'rm -f "$KEYDIR/service-account.json"; rmdir "$KEYDIR"' EXIT HUP INT TERM
# USER APPROVAL GATE: creates one long-lived private key; do not run automatically.
gcloud iam service-accounts keys create "$KEYDIR/service-account.json" \
  --iam-account="$SA" --project="$PROJECT" --key-file-type=json
chmod 600 "$KEYDIR/service-account.json"
# Direct encrypted Cloud Shell -> VPS stream, no repository/intermediate download.
# Destination must not already exist: rotation is a separate procedure below.
ssh -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$KNOWN_HOSTS" \
  "$VPS_ADMIN@$VPS_HOST" \
  'sudo -n sh -c '\''set -eu; install -d -o root -g 20001 -m 0750 /etc/paperoffice/google; test ! -e /etc/paperoffice/google/service-account.json; umask 077; cat > /etc/paperoffice/google/service-account.json; chown root:20001 /etc/paperoffice/google/service-account.json; chmod 0440 /etc/paperoffice/google/service-account.json'\''' \
  < "$KEYDIR/service-account.json"
```

Use an administrator authorized for this destination and sudo operation; do not weaken sudo or host checking to make the command pass. If streaming fails midway, treat the destination as incomplete: authorized operator removes/replaces it securely before any activation. On transfer failure the created Google key still exists: revoke it explicitly by its non-secret key ID if abandoning the handoff. Local deletion is not revocation and secure erase of Cloud Shell storage is not guaranteed.

On VPS, verify **metadata only**: `sudo stat -c '%U %g %a %n' /etc/paperoffice/google /etc/paperoffice/google/service-account.json` must show root ownership, group `20001`, directory `750`, file `440`. Group `20001` is a dedicated credential-reading group; grant it only to the approved runtime containers. Other host principals must not belong to it. No key contents in logs/backups except separately approved encrypted secret backup. Check JSON identity/project locally with a script that emits only PASS/FAIL; do not `cat` it. No Google token request is required for metadata validation.

## Deployment handoff (separate approval; no restart here)

`deploy/compose.google-auth.yaml` overlays the base/production definitions. It adds supplemental group 20001 and an exact **read-only file mount**, refuses absent host files (`create_host_path: false`), and pins the project/processor/region. Credential path inside containers is `/run/secrets/google/service-account.json`. It preserves base encryption-key/staging mounts. The root `.dockerignore` allowlists build source/config inputs; `.env`, data, arbitrary JSON key files, Git and host dependencies cannot enter the root Docker build context. Always store runtime keys **outside the repository**. This is source/config validation, not a fresh production image build.

After explicit deployment approval, use the existing approved deployment procedure with these three compose files in order:

```sh
docker compose -f compose.yaml -f compose.prod.yaml -f deploy/compose.google-auth.yaml ...
```

This overlay does **not** enable full-live, attachments, change scanner acceptance, provide Workspace access, configure Vertex prices/model, or authorize paid work. Preserve messaging-only/developer/sensitive-intake-disabled restrictions until separately approved. Full-live still requires an approved PostgreSQL financial authorization UUID, applied reviewed migrations, reliable exact-scope EUR quotes, and output/page bounds; empty/missing settings deny paid work. See `FINANCIAL_GUARD.md`. Do not switch provider mode just to test credentials.

Workspace: existing OAuth refresh-token file/client configuration remains the alternative for Drive/Sheets. A Cloud IAM role does not grant Drive/Sheets access. Service-account fallback needs an explicitly shared/approved Workspace destination (Shared Drive where supported); personal Drive storage/quota and ownership must be reviewed. No domain-wide delegation or student-record writes are approved by this handoff.

## Rotation, restart, failure recovery

The loader reads the key once at process startup. Replacing a file does **not** hot-reload the in-memory signing key; a single-file bind mount also keeps the old inode after host atomic replacement. Rotation therefore requires approved **container recreation**, not merely a process signal/restart assumption.

1. Approve one replacement key and record old/new non-secret key IDs and expiry/rotation deadline in the protected operations inventory. No key JSON in that inventory. Limit overlapping active keys and rotate on the organization's schedule or immediately after suspected exposure.
2. Transfer replacement to a private sibling file via the same verified SSH route, verify identity/metadata, root:20001 / 0440. Keep old file protected for bounded rollback, then atomically rename the new file to the configured path.
3. At an approved maintenance window stop new intake, let authorized jobs drain, recreate **all** credential consumers (api/worker/scheduler) using the reviewed deployment topology. Observe secret-free startup/health. This run did not execute recreation or token exchange; an approved auth-only check must not invoke paid providers or Google student records.
4. Revoke the old Google key only after all consumers use the replacement. Already issued access tokens may remain valid until expiry; deleting a key is not instant token revocation. After compromise, stop outbound activity and follow incident response rather than relying on cache expiry.
5. Remove obsolete protected key files after rollback window. For rollback use only a still-valid approved key and recreate consumers again. If IAM policy disables key creation, stop; do not bypass organization controls. Supply a trusted external issuer/WIF design instead.

## Synthetic evidence / open gates

Observed REDs: concurrency/redirect contract, attacker endpoint rejection, signing-error sanitization and invalid expiry; separate malformed-key loader RED. Tests use a generated **synthetic** RSA key and injected transport only; no live tokens, paid requests, or Google writes. `python3 deploy/native-scanner/verify-checks.py` exercises typecheck/lint/build, unit/integration/e2e with isolated PostgreSQL 17 via existing `sudo -n docker` harness. See TASKS production-auth checkpoint for latest counts. Compose merge assertions verified read-only/fail-on-absent mounts, group 20001, pinned project and all five preserved base+credential mounts for each runtime service without loading runtime env secrets.

Still blocked: explicit key creation/transfer approval, current IAM/billing/credential acceptance, Workspace destinations and permissions, trustworthy prices/model/financial provisioning, production artifact/deployment/scanner acceptance, approved recreation and live auth-only acceptance. Synthetic success is **not** a running production authentication claim.
