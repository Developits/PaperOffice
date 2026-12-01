# Data Flow, Key Rotation, and Retention Architecture

```mermaid
flowchart LR
  WA["Student / Admin WhatsApp"] <--> OWA["OpenWA Sandboxed Container (UID 20002, AppArmor/seccomp)"]
  OWA <-->|"HMAC-SHA256 / Internal Network"| API["PaperOffice API (Hono)"]
  API -->|"Atomic Inbox + Job Ledger"| PG["PostgreSQL 17 (Internal Network Only)"]
  PG --> WRK["pg-boss Worker"]
  WRK -->|"Unix Socket (Bytes Only)"| VAL["Isolated ClamAV + qpdf + Pillow Validator"]
  WRK -->|"AES-256-GCM"| STG["Private Encrypted Staging"]
  WRK -->|"OAuth2 SA"| DOCAI["Google Document AI OCR"]
  WRK -->|"OAuth2 SA"| VTX["Google Vertex AI (Gemini Flash)"]
  WRK -->|"OAuth2 Workspace"| DRV["Google Drive + Sheets"]
  PG -->|"AES-256-GCM pg_dump"| BKP["Off-Host Encrypted Backup"]
```

## Key Management & Rotation
- **Key files (`0600` / `0440` read-only mounts):** `temp.key` (staging AES-256-GCM), `field.key` (DB cipher_* AES-256-GCM), `passport.key` (HMAC-SHA256 lookup), GCP service-account JSON, Workspace refresh token.
- **Field key rotation:** Increment `KEY_VERSION`, add the new key to the keyring, decrypt with `decryptFieldWithKeyring`, and re-encrypt with `rotateFieldEnvelope`.
- **Passport HMAC rotation:** Query with `passportLookupHmacCandidates([newKey, oldKey], raw)` during the transition window so existing students are matched without creating duplicate records.

## Retention Reconciliation (7-Day Staging vs 14-Day Backup)
- **Temporary staging (`TEMP_RETENTION_DAYS=7`, `POST_SYNC_TEMP_RETENTION_HOURS=24`):** Encrypted originals and OCR drafts are deleted from VPS staging once Drive + Sheets receipts are verified or 7 days after last student activity (never deleting unresolved `sync_jobs`).
- **Encrypted backups (`BACKUP_RETENTION_DAYS=14`):** Nightly `pg_dump` backups contain workflow state and encrypted `cipher_*` fields, **not** raw document binaries. Upon restore (`restore:verify --reconcile`), any document whose temporary staging bytes are missing is marked `NEEDS_REUPLOAD` while `SAVED` Drive/Sheets receipts remain intact.
