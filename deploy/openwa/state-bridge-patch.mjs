// OpenWA 5.14.1 still assumes WAWebSocketModel.default; current WA exports Socket.
// Apply only to the packaged wapi.js during image build, never a running page.
import { readFileSync, writeFileSync } from 'node:fs';
const file = process.argv[2];
if (!file) throw new Error('Usage: node state-bridge-patch.mjs <core/dist/transport/assets/wapi.js>');
const source = readFileSync(file, 'utf8');
const before = "window.Store.State.default.on('change:state', ({ state }) => callback(state))";
const after = "(window.Store.State.Socket || window.Store.State.default).on('change:state', ({ state }) => callback(state))";
if (source.split(before).length !== 2 || source.includes(after)) {
  throw new Error('Unsupported OpenWA state bridge asset: expected exactly one unpatched registration');
}
writeFileSync(file, source.replace(before, after));
console.log('Patched OpenWA state bridge Socket/default compatibility');
