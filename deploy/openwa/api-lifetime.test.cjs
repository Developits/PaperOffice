'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createRequire } = require('node:module');
const load = createRequire('/opt/openwa/package.json');
for (const target of ['/api/messages/sendText','/%61pi/messages/sendText','http://127.0.0.1:8080/api/messages/sendText']) {
test(`${target}: actual API holds admission through slow JSON response (synthetic method)`, async () => {
  const { ApiServer } = load('@open-wa/api');
  const { ConfigSchema } = load('@open-wa/config');
  const server = new ApiServer({ config: ConfigSchema.parse({ sessionId: 'synthetic', apiKey: 'test', host: '127.0.0.1', port: 8080, dashboard: false }) });
  let calls = 0;
  server.setClient({ isConnected: () => true, sendText: async () => { calls++; return 'data:application/pdf;base64,' + 'A'.repeat(20 * 1024 * 1024); } });
  await server.start();
  const send = (path=target) => http.request({hostname:'127.0.0.1',port:8080,path, method: 'POST', headers: { 'x-api-key': 'test', 'content-type': 'application/json' } });
  let first, response;
  try {
    first = send(); first.end(JSON.stringify({to:'12345678900@c.us',content:'synthetic'}));
    response = await new Promise((r,j) => {first.on('response', r); first.on('error',j);});
    response.pause();
    await new Promise(r => setTimeout(r, 80));
    const second = send('/api/messages/sendText'); second.end(JSON.stringify({to:'12345678900@c.us',content:'synthetic'}));
    const status = await new Promise((r,j)=>{second.on('response', s=>{s.resume();r(s.statusCode);});second.on('error',j);});
    assert.equal(status,429, 'response lifetime must retain admission');
    assert.equal(calls,1);
    response.destroy(); first.destroy();
  } finally { response?.destroy();first?.destroy();await server.stop(); }
});
}
