import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const UNSAFE_FLAGS = [
  'ignore-certificate-errors',
  'ignore-certifcate-errors',
  'disable-site-isolation-trials',
  'disable-features=site-per-process',
];

test('dedicated nonroot image, sandbox-required config, and stripped unsafe upstream args', async () => {
  const dockerfile = readFileSync('/opt/openwa/checks/Dockerfile', 'utf8');
  assert.match(dockerfile, /USER 20002:20002/);
  assert.match(dockerfile, /browser-args-patch\.mjs/);

  const { default: config } = await import('/opt/openwa/wa.config.mjs');
  assert.ok(!config.chromiumArgs.some((x) => /no-sandbox|disable-setuid-sandbox/.test(x)));
  assert.ok(config.plugins.includes('/opt/openwa/node_modules/@open-wa/integration-webhook/dist/index.mjs'));
  assert.ok(config.plugins.every((ref) => ref.startsWith('/')));

  for (const rel of ['dist/index.cjs', 'dist/index.mjs']) {
    const content = readFileSync(`/opt/openwa/node_modules/@open-wa/core/${rel}`, 'utf8');
    for (const flag of UNSAFE_FLAGS) {
      assert.equal(content.includes(flag), false, `Unexpected ${flag} in ${rel}`);
    }
  }
});

test('browser-args-patch fails closed on version drift, hash drift, and double application', () => {
  const root = mkdtempSync(join(tmpdir(), 'po-core-guard-'));
  try {
    mkdirSync(join(root, 'dist'));
    for (const name of ['index.cjs', 'index.mjs']) {
      copyFileSync(`/opt/openwa/node_modules/@open-wa/core/dist/${name}`, join(root, 'dist', name));
    }
    const before = ['index.cjs', 'index.mjs'].map((n) => readFileSync(join(root, 'dist', n), 'utf8'));

    // Version drift
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '5.14.2' }));
    let res = spawnSync(process.execPath, ['/opt/openwa/checks/browser-args-patch.mjs', root], { encoding: 'utf8' });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Unexpected core version/);

    // Hash drift / double-apply (already patched artifacts)
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '5.14.1' }));
    res = spawnSync(process.execPath, ['/opt/openwa/checks/browser-args-patch.mjs', root], { encoding: 'utf8' });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Unrecognized core artifact/);

    assert.deepEqual(['index.cjs', 'index.mjs'].map((n) => readFileSync(join(root, 'dist', n), 'utf8')), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
