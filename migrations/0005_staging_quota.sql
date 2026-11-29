-- Durable ciphertext charges, separate from job leases. Never age-release stored objects.
CREATE TABLE staging_reservations (
  id TEXT PRIMARY KEY,
  staging_key TEXT NOT NULL UNIQUE,
  contact_id TEXT NOT NULL,
  reserved_bytes BIGINT NOT NULL CHECK (reserved_bytes > 0),
  state TEXT NOT NULL CHECK (state IN ('PENDING','STORED')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX staging_reservations_contact ON staging_reservations(contact_id);
-- Charge already-referenced originals on upgrade; physical admission additionally
-- counts all legacy/orphan/partial files, so unknown objects cannot evade global capacity.
INSERT INTO staging_reservations(id,staging_key,contact_id,reserved_bytes,state,expires_at)
SELECT 'legacy:' || p.id, p.staging_key, COALESCE(i.contact_id,'unattributed'), p.byte_size+28, 'STORED', now()
FROM document_parts p JOIN documents d ON d.id=p.document_id
LEFT JOIN inbound_messages i ON i.id=d.source_message_id
WHERE p.staging_key IS NOT NULL AND p.byte_size>0
ON CONFLICT (staging_key) DO NOTHING;
