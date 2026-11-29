'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const load = createRequire('/opt/openwa/package.json');
const delay = ms => new Promise(r => setTimeout(r, ms));
const chatId = '12345678900@c.us', messageId = `false_${chatId}_ABC123`;
const key = Buffer.alloc(32, 7);
const expanded = Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(32), 'WhatsApp Document Keys', 112));
function encrypt(plain) {
 const cipher = crypto.createCipheriv('aes-256-cbc', expanded.subarray(16,48), expanded.subarray(0,16));
 const data = Buffer.concat([cipher.update(plain),cipher.final()]);
 return Buffer.concat([data,crypto.createHmac('sha256',expanded.subarray(48,80)).update(expanded.subarray(0,16)).update(data).digest().subarray(0,10)]);
}
const plain = Buffer.from('%PDF-1.4 harmless synthetic document');
function message(size=plain.length) { return { id:messageId, body:'', content:'', type:'document', t:1, timestamp:1,
 from:chatId,to:'99999999999@c.us',self:'in',ack:1,sender:{id:chatId},chat:{id:chatId,isGroup:false,contact:{id:chatId}},
 chatId,isGroupMsg:false,isMedia:true,isNotification:false,fromMe:false,isQuotedMsgAvailable:false,
 mimetype:'application/pdf',size,mediaKey:key.toString('base64'),filehash:'synthetic',clientUrl:'https://mmg.whatsapp.net/file' }; }
function request(body, path=globalThis.regressionTarget || '/api/media/decrypt') {
 const req=http.request({hostname:'127.0.0.1',port:8080,path,method:body===undefined?'GET':'POST',headers:{'x-api-key':'test','content-type':'application/json'}});
 const result=new Promise((resolve,reject)=>{req.on('error',reject);req.on('response',res=>{let chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString()}));res.on('error',reject);});});
 req.end(body===undefined?undefined:JSON.stringify(body)); return {req,result};
}
for (const target of ['/%61pi/media/decrypt','http://127.0.0.1:8080/api/media/decrypt']) {
test(`${target}: real installed API + native Client/schema + adapter -> authenticated decrypt -> TLS; cancellation, deadline and recovery`, async()=>{
 globalThis.regressionTarget=target;
 const cert=fs.readFileSync('/tls/cert.pem'); let mode='ok', requests=0, stallCloses=0;
 const cdn=https.createServer({key:fs.readFileSync('/tls/key.pem'),cert},(req,res)=>{
  requests++;
  if(mode==='stall') {res.on('close',()=>stallCloses++);res.writeHead(200);res.write('x');}
  else if(mode==='large') res.end(encrypt(Buffer.alloc(15*1024*1024,65)));
  else res.end(encrypt(plain));
 });
 await new Promise(r=>cdn.listen(0,'127.0.0.1',r));
 const original=https.request;
 https.request=(url,opts,cb)=>original({...opts,hostname:'127.0.0.1',port:cdn.address().port,path:new URL(url).pathname,servername:'mmg.whatsapp.net',ca:cert},cb);
 const { Client }=load('@open-wa/client');
 const client=new Client({client:{sessionId:'synthetic',events:{},observability:{},plugins:{bindRuntime(){}},registerFinalizationHook(){}},transport:{evaluate:async(fn,arg)=>{assert.equal(arg.messageId,messageId);return message();}}});
 client.isConnected=()=>true;
 const {ApiServer}=load('@open-wa/api');const {ConfigSchema}=load('@open-wa/config');
 const api=new ApiServer({config:ConfigSchema.parse({sessionId:'synthetic',apiKey:'test',host:'127.0.0.1',port:8080,dashboard:false})});
 api.setClient(client);await api.start();
 try {
  // Compile/load the real application adapter, not an imitation of its routes.
  require('/app/node_modules/tsx/dist/cjs/index.cjs');
  const {OpenWaDeveloperMediaProvider}=require('/app/src/adapters/openwa-developer-media.ts');
  const {encodeOpenWaMediaId}=require('/app/src/conversation/openwa-webhook.ts');
  const provider=new OpenWaDeveloperMediaProvider({baseUrl:'http://127.0.0.1:8080',apiKey:'test',sessionId:'synthetic',allowedChatIds:[chatId]});
  const resolution=await provider.resolve(encodeOpenWaMediaId(chatId,messageId));
  assert.equal(resolution.url,`http://127.0.0.1:8080/api/messages/get?messageId=${encodeURIComponent(messageId)}`);
  const downloaded=await provider.download(resolution);assert.deepEqual(downloaded.bytes,plain);
  const invalid=await request({message:{id:messageId}}).result;assert.equal(invalid.status,400);
  // Disconnect during actual upstream transfer, not merely after helper completion.
  mode='stall';const before=requests, closed=stallCloses;
  const pending=request({message:message()});pending.result.catch(()=>{});
  for(let i=0;requests===before&&i<100;i++)await delay(10);
  assert.equal(requests,before+1);
  assert.equal((await request({message:message()}).result).status,429);
  pending.req.destroy();
  for(let i=0;stallCloses===closed&&i<100;i++)await delay(10);
  assert.ok(stallCloses>closed,'API disconnect closes actual TLS downloader');await delay(30);
  mode='ok';assert.equal((await request({message:message()}).result).status,200);
  // Fixed 10s total API budget is inherited by real downloader.
  mode='stall';const closedDeadline=stallCloses,start=Date.now();
  await request({message:message()}).result.catch(()=>{});
  assert.ok(Date.now()-start>=9500 && Date.now()-start<12000);
  for(let i=0;stallCloses===closedDeadline&&i<100;i++)await delay(10);
  assert.ok(stallCloses>closedDeadline,'deadline closes TLS socket');await delay(30);
  mode='ok';assert.equal((await request({message:message()}).result).status,200);
  // Actual decrypt/DataURL 15MiB result held in paused JSON response.
  mode='large';const slow=http.request({hostname:'127.0.0.1',port:8080,path:target,method:'POST',headers:{'x-api-key':'test','content-type':'application/json'}});
  const responsePromise=new Promise((r,j)=>{slow.on('response',r);slow.on('error',j);});
  slow.end(JSON.stringify({message:message(15*1024*1024)}));const response=await responsePromise;response.pause();await delay(80);
  assert.equal(response.statusCode,200);assert.equal((await request({message:message()}).result).status,429);
  const socket=response.socket;for(let i=0;!socket.destroyed&&i<115;i++)await delay(100);
  // A paused receiver may not observe peer close until reading; server release is checked by recovery.
  mode='ok';assert.equal((await request({message:message()}).result).status,200,'response total deadline releases admission before client closes');
  response.destroy();slow.destroy();
 } finally { https.request=original;await api.stop();cdn.closeAllConnections();await new Promise(r=>cdn.close(r)); }
});
}
