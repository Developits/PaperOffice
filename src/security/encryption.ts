import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface FieldEnvelope {
  readonly v: number;
  readonly nonce: string;
  readonly tag: string;
  readonly ct: string;
}

function assertKey(key: Buffer): void {
  if (key.length !== 32) throw new Error('FIELD_KEY_LENGTH_INVALID');
}

export function encryptField(plaintext: string, key: Buffer, keyVersion: number): string {
  assertKey(key);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const envelope: FieldEnvelope = {
    v: keyVersion,
    nonce: nonce.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  };
  return JSON.stringify(envelope);
}

export function decryptField(envelopeJson: string, key: Buffer): string {
  assertKey(key);
  const envelope = JSON.parse(envelopeJson) as FieldEnvelope;
  if (envelope.v === undefined || envelope.nonce === undefined || envelope.tag === undefined || envelope.ct === undefined) {
    throw new Error('FIELD_ENVELOPE_INVALID');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.ct, 'base64')),
    decipher.final(),
  ]);
  return plaintext.toString('utf8');
}
