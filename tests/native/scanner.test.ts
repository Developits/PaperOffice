import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { NativeScanner } from '../../src/security/scanner.js';

const exec = promisify(execFile);
const native = process.env['RUN_NATIVE_SCANNER'] === '1' ? it : it.skip;
const clamBinary = process.env['CLAM_BINARY'] ?? 'clamdscan';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAFElEQVR4nGP8//8/AwwwMSABFA4Aby0DAyMYAwQAAAAASUVORK5CYII=', 'base64');

native('accepts harmless PDF and PNG with real tools and removes plaintext scratch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-cleanup-'));
  try {
    const scanner = new NativeScanner({ clamBinary, scratchRoot: root });
    await expect(scanner.scan(pdf(2), 'application/pdf')).resolves.toEqual({ status: 'PASSED' });
    await expect(scanner.scan(png, 'image/png')).resolves.toEqual({ status: 'PASSED' });
    expect(await readdir(root)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

native('quarantines the standard harmless EICAR antivirus test signature', async () => {
  const eicar = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
  await expect(new NativeScanner({ clamBinary }).scan(eicar, 'image/png')).resolves.toEqual({
    status: 'QUARANTINED', reason: 'MALWARE_SIGNATURE',
  });
}, 60_000);

native('quarantines malformed PDF instead of accepting it', async () => {
  await expect(new NativeScanner({ clamBinary }).scan(Buffer.from('%PDF-1.7\\ninvalid synthetic PDF'), 'application/pdf'))
    .resolves.toEqual({ status: 'QUARANTINED', reason: 'PDF_VALIDATION_FAILED' });
}, 60_000);

native('fails closed on missing validator and removes scratch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-cleanup-'));
  try {
    await expect(new NativeScanner({ clamBinary, qpdfBinary: '/missing-qpdf', scratchRoot: root })
      .scan(pdf(1), 'application/pdf')).rejects.toThrow('SCANNER_UNAVAILABLE');
    expect(await readdir(root)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

native('fails closed on native scanner timeout and removes scratch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-cleanup-'));
  try {
    await expect(new NativeScanner({ clamBinary, timeoutMs: 1, scratchRoot: root })
      .scan(png, 'image/png')).rejects.toThrow('SCANNER_UNAVAILABLE');
    expect(await readdir(root)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

native('fails closed when the configured clamd daemon is unavailable', async () => {
  await expect(new NativeScanner().scan(png, 'image/png')).rejects.toThrow('SCANNER_UNAVAILABLE');
});

// Structurally valid blank synthetic pages, no student content.
function pdf(pages: number): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(' ')}] >>`,
    ...Array.from({ length: pages }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << >> >>'),
  ];
  let text = '%PDF-1.7\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(text));
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(text);
  text += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  text += offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  text += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text);
}

native('rejects parsed over-limit PDF pages hidden in object streams', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-fixture-'));
  try {
    await writeFile(join(root, 'input.pdf'), pdf(3));
    await exec('qpdf', ['--object-streams=generate', join(root, 'input.pdf'), join(root, 'compressed.pdf')]);
    const bytes = await readFile(join(root, 'compressed.pdf'));
    expect(bytes.toString('latin1').match(/\/Type\s*\/Page(?!s)/g)).toBeNull();
    const scanner = new NativeScanner({ clamBinary, maxPages: 2 });
    await expect(scanner.scan(bytes, 'application/pdf')).resolves.toEqual({ status: 'QUARANTINED', reason: 'TOO_MANY_PAGES' });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

native('rejects an encrypted PDF even with an empty user password', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-fixture-'));
  try {
    await writeFile(join(root, 'input.pdf'), pdf(1));
    await exec('qpdf', ['--encrypt', '', 'synthetic-owner-password', '256', '--', join(root, 'input.pdf'), join(root, 'encrypted.pdf')]);
    const scanner = new NativeScanner({ clamBinary });
    await expect(scanner.scan(await readFile(join(root, 'encrypted.pdf')), 'application/pdf'))
      .resolves.toEqual({ status: 'QUARANTINED', reason: 'CORRUPT_OR_ENCRYPTED' });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);
