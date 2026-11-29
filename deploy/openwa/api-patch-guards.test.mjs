import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
test('API build patch fails closed on version/hash drift and double application', () => {
 const root=mkdtempSync(join(tmpdir(),'po-api-guard-'));
 try {
  mkdirSync(join(root,'dist'));
  const path=join(root,'dist/index.cjs');
  for(const [version, source, expected] of [
   ['5.14.2','unrecognized','Unexpected API version'],
   ['5.14.1','unrecognized','Unrecognized API artifact'],
   ['5.14.1',readFileSync('/opt/openwa/node_modules/@open-wa/api/dist/index.cjs','utf8'),'Unrecognized API artifact'],
  ]) {
   writeFileSync(join(root,'package.json'),JSON.stringify({version}));writeFileSync(path,source);
   const result=spawnSync(process.execPath,['/opt/openwa/checks/api-lifetime-patch.mjs',root],{encoding:'utf8'});
   assert.notEqual(result.status,0);assert.ok(result.stderr.includes(expected));assert.equal(readFileSync(path,'utf8'),source);
  }
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('decrypt build patch validates both hashes before changing either artifact',()=>{
 const root=mkdtempSync(join(tmpdir(),'po-decrypt-guard-'));
 try {
  mkdirSync(join(root,'dist'));writeFileSync(join(root,'package.json'),JSON.stringify({version:'5.14.1'}));
  for(const name of ['index.cjs','index.mjs'])copyFileSync(`/opt/openwa/node_modules/@open-wa/decrypt/dist/${name}`,join(root,'dist',name));
  const before=['index.cjs','index.mjs'].map(name=>readFileSync(join(root,'dist',name),'utf8'));
  const result=spawnSync(process.execPath,['/opt/openwa/checks/decrypt-download-patch.mjs',root],{encoding:'utf8'});
  assert.notEqual(result.status,0);assert.match(result.stderr,/Unrecognized upstream artifact/);
  assert.deepEqual(['index.cjs','index.mjs'].map(name=>readFileSync(join(root,'dist',name),'utf8')),before);
 }finally{rmSync(root,{recursive:true,force:true});}
});
