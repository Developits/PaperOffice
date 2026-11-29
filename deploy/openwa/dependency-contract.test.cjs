'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const load = createRequire('/opt/openwa/package.json');
test('patched image-size and datauri parser/CSS dimension contract', async () => {
  assert.equal(JSON.parse(fs.readFileSync('/opt/openwa/node_modules/image-size/package.json')).version, '2.0.3');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=', 'base64');
  assert.equal(load('image-size').imageSize(png).width, 1);
  const Parser = load('datauri/parser');
  assert.equal(new Parser().format('fixture.png', png).content, `data:image/png;base64,${png.toString('base64')}`);
  fs.writeFileSync('/tmp/fixture.png', png);
  const css = await load('datauri/css')('/tmp/fixture.png', { width: true, height: true, backgroundSize: true });
  assert.match(css, /1px/);
  const malformed = Buffer.alloc(16); malformed.write('icns'); malformed.writeUInt32BE(16, 4); malformed.write('is32', 8); // zero-size entry: formerly infinite loop
  assert.throws(() => load('image-size').imageSize(malformed));
});
