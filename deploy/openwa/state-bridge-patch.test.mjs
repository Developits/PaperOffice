import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';

const patch = new URL('./state-bridge-patch.mjs', import.meta.url);
const fixture = `window.WAPI.onStateChanged = function (callback) {
    window.Store.State.default.on('change:state', ({ state }) => callback(state))
    return true;
}`;
function patched(source) {
  const dir = mkdtempSync(join(tmpdir(), 'openwa-state-'));
  try {
    const file = join(dir, 'wapi.js');
    writeFileSync(file, source);
    if (existsSync(patch)) {
      const run = spawnSync(process.execPath, [patch.pathname, file], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
    }
    return readFileSync(file, 'utf8');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
test('modern Socket export registers the required state bridge and forwards state', () => {
  let observed;
  const emitter = { on(event, cb) { assert.equal(this, emitter); assert.equal(event, 'change:state'); cb({ state: 'CONNECTED' }); } };
  const window = { WAPI: {}, Store: { State: { Socket: emitter } } };
  vm.runInNewContext(patched(fixture), { window });
  assert.equal(window.WAPI.onStateChanged(state => { observed = state; }), true);
  assert.equal(observed, 'CONNECTED');
});
test('legacy default export remains supported', () => {
  let registered = false;
  const window = { WAPI: {}, Store: { State: { default: { on() { registered = true; } } } } };
  vm.runInNewContext(patched(fixture), { window });
  assert.equal(window.WAPI.onStateChanged(() => {}), true);
  assert.equal(registered, true);
});
test('missing emitter fails rather than asserting bridge readiness', () => {
  const window = { WAPI: {}, Store: { State: {} } };
  vm.runInNewContext(patched(fixture), { window });
  assert.throws(() => window.WAPI.onStateChanged(() => {}), /reading 'on'/);
});
test('patch refuses unknown, duplicated and already patched assets without writing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openwa-state-'));
  try {
    for (const source of ['unknown', fixture + fixture, patched(fixture)]) {
      const file = join(dir, 'wapi.js');
      writeFileSync(file, source);
      const run = spawnSync(process.execPath, [patch.pathname, file], { encoding: 'utf8' });
      assert.notEqual(run.status, 0);
      assert.equal(readFileSync(file, 'utf8'), source);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('exact installed asset supports modern state bridge', { skip: !process.env.OPENWA_WAPI_ASSET }, () => {
  const source = patched(readFileSync(process.env.OPENWA_WAPI_ASSET, 'utf8'));
  const method = source.match(/window\.WAPI\.onStateChanged = function \(callback\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(method, 'packaged state bridge function must exist');
  let registered = false;
  const window = { WAPI: {}, Store: { State: { Socket: { on() { registered = true; } } } } };
  vm.runInNewContext(method, { window });
  assert.equal(window.WAPI.onStateChanged(() => {}), true);
  assert.equal(registered, true);
});
