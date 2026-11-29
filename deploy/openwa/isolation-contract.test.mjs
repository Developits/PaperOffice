import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
test('dedicated nonroot image and sandbox-required config', async () => {
 const dockerfile=readFileSync('/opt/openwa/checks/Dockerfile','utf8');
 assert.match(dockerfile,/USER 20002:20002/);
 const {default: config}=await import('/opt/openwa/wa.config.mjs');
 assert.ok(!config.chromiumArgs.some(x=>/no-sandbox|disable-setuid-sandbox/.test(x)));
});
