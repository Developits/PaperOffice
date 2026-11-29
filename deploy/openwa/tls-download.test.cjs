'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const { performance } = require('node:perf_hooks');
const download = require('/opt/openwa/node_modules/@open-wa/decrypt/dist/paperoffice-download.cjs');
test('real TLS hostname validation, headers, redirect denial; loopback synthetic CDN only', async () => {
 const cert = fs.readFileSync('/tls/cert.pem');
 let mode='ok', requests=0;
 const server=https.createServer({key:fs.readFileSync('/tls/key.pem'),cert},(req,res)=>{
  requests++;
  assert.equal(req.headers['accept-encoding'],'identity');
  assert.equal(req.headers.origin,'https://web.whatsapp.com/');
  assert.equal(req.headers.referer,'https://web.whatsapp.com/');
  if(mode==='redirect'){res.writeHead(302,{location:'https://mmg.whatsapp.net/other'});res.end();}
  else res.end('synthetic');
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const original=https.request;
 let trusted=true, hostname='mmg.whatsapp.net';
 https.request=(url,options,cb)=>original({ ...options, hostname:'127.0.0.1',port:server.address().port,path:new URL(url).pathname,servername:hostname,ca:trusted?cert:undefined},cb);
 try{
  assert.equal((await download.download('https://mmg.whatsapp.net/file',{deadline:performance.now()+2000})).toString(),'synthetic');
  mode='redirect';const before=requests;
  await assert.rejects(download.download('https://mmg.whatsapp.net/file',{deadline:performance.now()+2000}),/MEDIA_REDIRECT/);
  assert.equal(requests,before+1);
  mode='ok';hostname='wrong.invalid';
  await assert.rejects(download.download('https://mmg.whatsapp.net/file',{deadline:performance.now()+2000}),/MEDIA_TRANSPORT/);
  hostname='mmg.whatsapp.net';trusted=false;
  await assert.rejects(download.download('https://mmg.whatsapp.net/file',{deadline:performance.now()+2000}),/MEDIA_TRANSPORT/);
 }finally{https.request=original;server.closeAllConnections();await new Promise(r=>server.close(r));}
});
