import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Local, narrowly pinned workaround: OpenWA 5.14.1 drops the configured profile.
export function patchPersistentProfile(source) {
  const original = 'const resolvedUserDataDir = void 0;';
  if (source.split(original).length !== 2) throw new Error('OPENWA_PROFILE_PATCH_POINT_MISMATCH');
  return source.replace(original, 'const resolvedUserDataDir = options.userDataDir;');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) throw new Error('OPENWA_CORE_FILE_REQUIRED');
  const source = readFileSync(file, 'utf8');
  const launch = 'browser: this.options.browser,\n\t\t\targs:';
  if (source.split(launch).length !== 2) throw new Error('OPENWA_PROFILE_LAUNCH_PATCH_POINT_MISMATCH');
  writeFileSync(file, patchPersistentProfile(source).replace(launch, 'browser: this.options.browser,\n\t\t\tuserDataDir: this.options.userDataDir,\n\t\t\targs:'));
  console.log('Applied pinned OpenWA persistent-profile forwarding workaround.');
}
