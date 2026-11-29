import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = process.argv[2];
if (!root) throw new Error('Expected @open-wa/decrypt package directory');
if (JSON.parse(readFileSync(resolve(root, 'package.json'))).version !== '5.14.1') throw new Error('Unexpected decrypt version');
const pins = { 'index.cjs': '055ad7ca2b62c2b3ee16ffbe9f43edb0ac3538b45f5cec94bc25533933183102', 'index.mjs': '3cafd9980c0238796e4436d2059b2c3204b5699010753f77d81d58d2bb1b0a8a' };
// Validate BOTH original artifacts before any mutation; reject upgrades and double application.
const files = Object.entries(pins).map(([name, hash]) => {
  const path = resolve(root, 'dist', name), source = readFileSync(path, 'utf8');
  if (createHash('sha256').update(source).digest('hex') !== hash) throw new Error(`Unrecognized upstream artifact: ${name}`);
  return { name, path, source };
});
for (const { name, path, source } of files) {
  const start = source.indexOf('async function downloadEncryptedMedia(url, options) {');
  const end = source.indexOf('// src/decrypt.ts', start);
  if (start < 0 || end < 0) throw new Error('Downloader marker missing');
  const loader = name.endsWith('cjs') ? 'const poMedia = require("./paperoffice-download.cjs");\n' : 'import poMedia from "./paperoffice-download.cjs";\n';
  let patched = loader + source.slice(0, start) + 'async function downloadEncryptedMedia(url, options) { return poMedia.download(url, options); }\n' + source.slice(end);
  const original = 'return decryptBuffer(await downloadEncryptedMedia((message.deprecatedMms3Url ?? message.clientUrl).trim(), opts), message.mediaKey, message.type, message.size, message.mimetype);';
  if (patched.split(original).length !== 2) throw new Error('Decrypt marker mismatch');
  patched = patched.replace(original, 'return poMedia.run(message, opts, async (options) => decryptBuffer(await downloadEncryptedMedia((message.deprecatedMms3Url ?? message.clientUrl).trim(), options), message.mediaKey, message.type, message.size, message.mimetype));');
  writeFileSync(path, patched);
}
copyFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'decrypt-download.cjs'), resolve(root, 'dist/paperoffice-download.cjs'));
console.log('Patched pinned @open-wa/decrypt 5.14.1 CJS + ESM');
