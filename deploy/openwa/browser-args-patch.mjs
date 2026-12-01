import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CORE_VERSION = '5.14.1';
const EXPECTED_HASHES = {
  'dist/index.cjs': 'c9e86d1f77e06420220d8b69e6d2ec743631477ca104ce1cdcda73cb7f9d9538',
  'dist/index.mjs': '8a4e20bae00a7c6b7a4d6b5b2951e93d568c2f890d2952f926a204859c30ceb0',
};

const UNSAFE_ARG_LINES = [
  '\t\t"--disable-site-isolation-trials",\n',
  '\t\t"--ignore-certificate-errors",\n',
  '\t\t"--ignore-certificate-errors-spki-list",\n',
  '\t\t"--ignore-certifcate-errors",\n',
  '\t\t"--ignore-certifcate-errors-spki-list",\n',
  '\t\t"--disable-features=site-per-process",\n',
];

const root = process.argv[2];
if (!root) {
  console.error('Usage: node browser-args-patch.mjs <@open-wa/core-dir>');
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (pkg.version !== CORE_VERSION) {
  console.error(`Unexpected core version: ${pkg.version}`);
  process.exit(1);
}

const patched = {};
for (const [rel, expectedSha] of Object.entries(EXPECTED_HASHES)) {
  const fullPath = join(root, rel);
  const source = readFileSync(fullPath, 'utf8');
  const actualSha = createHash('sha256').update(source).digest('hex');
  if (actualSha !== expectedSha) {
    console.error(`Unrecognized core artifact ${rel}: ${actualSha}`);
    process.exit(1);
  }
  let next = source;
  for (const needle of UNSAFE_ARG_LINES) {
    if (next.split(needle).length !== 2) {
      console.error(`Expected exact single match for ${JSON.stringify(needle)} in ${rel}`);
      process.exit(1);
    }
    next = next.replace(needle, '');
  }
  patched[fullPath] = next;
}

for (const [fullPath, content] of Object.entries(patched)) {
  writeFileSync(fullPath, content, 'utf8');
}
console.log('Applied pinned OpenWA browser-args hardening patch (6 unsafe flags removed).');
