import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
for (const kind of ['cjs','mjs']) {
  const source=readFileSync(`/opt/openwa/node_modules/@open-wa/core/dist/index.${kind}`,'utf8');
  const begin=source.indexOf('this.browser = await this.driver.launch({');
  assert.ok(begin>=0);
  const end=source.indexOf('\n\t\t});',begin);
  assert.ok(end>begin);
  const code=source.slice(begin,end+'\n\t\t});'.length);
  let captured;
  const context={options:{browser:undefined,userDataDir:'/data/browser'},driver:{async launch(options){captured=options;}},headless:true,executablePath:'/usr/bin/chromium',browserArgs:[],lightpanda:undefined};
  const run=vm.runInNewContext(`(async function(){${code}})`,{chromiumConfig:{chromiumArgs:[]},sanitizeBrowserArgs:()=>[]});
  await run.call(context);
  assert.equal(captured.userDataDir,'/data/browser',`${kind} Transport must pass configured profile to the real driver boundary`);
}
console.log('PASS: actual CJS and ESM Transport driver launch forwards persistent profile.');
