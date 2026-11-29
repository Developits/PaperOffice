import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { patchPersistentProfile } from './persistent-profile-patch.mjs';

test('honors an explicitly configured persistent Chromium profile', () => {
  const source = 'const resolvedUserDataDir = void 0;\nlaunch({userDataDir: resolvedUserDataDir});';
  const output = patchPersistentProfile(source);
  assert.match(output, /const resolvedUserDataDir = options\.userDataDir;/);
  assert.match(output, /launch\(\{userDataDir: resolvedUserDataDir\}\)/);
});
test('fails closed if the pinned upstream patch point changes', () => {
  assert.throws(() => patchPersistentProfile('different upstream source'), /PATCH_POINT_MISMATCH/);
  assert.throws(() => patchPersistentProfile('const resolvedUserDataDir = void 0;\nconst resolvedUserDataDir = void 0;'), /PATCH_POINT_MISMATCH/);
});
test('actual installed pinned core passes the same patch contract when supplied', () => {
  if (!process.env.OPENWA_CORE_FILE) return;
  assert.match(patchPersistentProfile(readFileSync(process.env.OPENWA_CORE_FILE, 'utf8')), /const resolvedUserDataDir = options\.userDataDir;/);
});
