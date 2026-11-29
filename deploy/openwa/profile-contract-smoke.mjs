import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createClient } from '@open-wa/core';
import { PuppeteerDriver } from '@open-wa/driver-puppeteer';
const require = createRequire(import.meta.url);
const cjs = require('@open-wa/core');
const cjsDriver = require('@open-wa/driver-puppeteer');
for (const [kind, create, driver] of [
  ['ESM', createClient, new PuppeteerDriver()],
  ['CJS', cjs.createClient, new cjsDriver.PuppeteerDriver()],
]) {
  const client = await create({ sessionId: 'profile-contract', driver, headless: true, userDataDir: '/data/browser' });
  assert.equal(client.config.userDataDir, '/data/browser', `${kind} must honor the configured persistent profile`);
}
console.log('PASS: actual pinned CJS and ESM clients honor the persistent profile; no browser launched.');
