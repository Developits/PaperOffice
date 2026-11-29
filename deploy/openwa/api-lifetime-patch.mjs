import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = process.argv[2];
if (!root || JSON.parse(readFileSync(resolve(root, 'package.json'))).version !== '5.14.1') throw new Error('Unexpected API version');
// API exports both import/require to this single CJS artifact.
const path = resolve(root, 'dist/index.cjs');
const source = readFileSync(path, 'utf8');
if (createHash('sha256').update(source).digest('hex') !== 'ddb7e5c35d8883fbf88d211be290bb3f4e5c3fe086ba985b9fa04ec6c0b24ac4') throw new Error('Unrecognized API artifact');
const marker = '\t\t\t\thonoListener(request, response);\n\t\t\t})';
if (source.split(marker).length !== 2) throw new Error('API listener marker mismatch');
writeFileSync(path, 'const poApi = require("./paperoffice-api-lifetime.cjs");\n' + source.replace(marker, '\t\t\t\tpoApi.handle(request, response, honoListener);\n\t\t\t})'));
copyFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'api-lifetime.cjs'), resolve(root, 'dist/paperoffice-api-lifetime.cjs'));
console.log('Patched pinned @open-wa/api 5.14.1 response lifetime');
