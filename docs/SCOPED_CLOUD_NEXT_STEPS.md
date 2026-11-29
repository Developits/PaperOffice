# Scoped Cloud setup — exact owner-approved target

Supersedes the earlier `eu` processor creation instructions. **Do not create another
processor or substitute `eu`.** Owner-approved existing target:

- Project: `clever-rite-515818-b7`
- Processor: `6b43766029d02cb3`
- Location: **`europe-west2`**, exactly
- Base: `https://europe-west2-documentai.googleapis.com`
- Resource: `projects/clever-rite-515818-b7/locations/europe-west2/processors/6b43766029d02cb3`
- Runtime account: `paperoffice-runtime@clever-rite-515818-b7.iam.gserviceaccount.com`

Owner-supplied setup facts are not independent authenticated verification. Earlier
screenshots showed Document AI, Vertex AI, IAM and IAM Credentials APIs and runtime
`roles/documentai.apiUser` / `roles/aiplatform.user`. Billing currency, processor
version/state, model availability and trusted EUR quotes still need verification.
The OCR location does not approve a Vertex model/region.

## Pending secure handoff

Owner can SSH from Cloud Shell to the VPS. Use existing narrow impersonation permission
on the specific account; API-user roles alone do not grant impersonation. No new IAM
grant, long-lived key or insecure key-generation workaround is authorized. Disable shell
tracing and use `umask 077`. Redirect the following command straight into a private file:

`gcloud auth print-access-token --impersonate-service-account=paperoffice-runtime@clever-rite-515818-b7.iam.gserviceaccount.com`

Transfer the file over authenticated SSH/SCP, never token contents as arguments,
environment, chat, stdout capture or logs. Intended VPS destination:

`/home/ubuntu/.config/paperoffice-verification/access-token.txt`

Directory: executing-user-owned **0700**. Regular file: same owner, **0600**, one link,
no symlink components. Keep outside the repo and synthetic test mounts. Delete Cloud
Shell temporary copy after confirmed secure transfer. This implementation slice did not
inspect presence or contents of the real credential. Transfer remains pending.

Token lifetime is approximately **one hour from issuance**, not transfer. Supply actual
conservative expiry separately as nonsecret metadata. If exact expiry is unavailable,
choose an earlier deadline measured from issuance, never from copying/touching the file.
Expiry/401 fails closed; a new secure handoff requires explicit operator action.

## Implemented isolated path

See `TOKEN_FILE_VERIFICATION.md`. `ShortLivedFileTokenProvider` implements `TokenProvider`.
`buildVerificationOcr` explicitly selects `short-lived-file`, constructs only a guarded
one-page/1 MiB OCR adapter, derives the trusted regional Google endpoint, and disables
automatic retries. It requires an existing run UUID/database and trusted quotes; it never
provisions a run or migrates. No messaging, Drive or Sheets adapters are constructed.

Production service-account loading/startup is unchanged. Do not point
`GOOGLE_APPLICATION_CREDENTIALS_FILE` at a token or fabricate service-account JSON.
External-account ADC/WIF and unattended production refresh remain unsupported.

The cumulative **100 EUR cent** guard (`0007_financial_runs`) is implemented but **not
live-active**. Secure auth, read-only Cloud/billing verification, trusted conservative EUR
quotes, exact processor/version/model, approved isolated migration/run provisioning and
all scanner/pilot/consent gates remain required. No pilot restart, attachment enablement,
Google/Workspace mutation, `:process` or `:generateContent` is authorized by handoff.
No paid call yet.
