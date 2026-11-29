import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import {spawnSync} from 'node:child_process';
assert.equal(process.getuid(),20002);
const status=fs.readFileSync('/proc/self/status','utf8');
assert.match(status,/CapEff:\s+0+\n/); assert.match(status,/NoNewPrivs:\s+1/); assert.match(status,/Seccomp:\s+2/);
for (const p of ['/etc/isolation-denied','/opt/openwa/isolation-denied']) assert.throws(()=>fs.writeFileSync(p,'x'), e=>['EROFS','EACCES'].includes(e.code));
for (const [dir,limit] of [['/tmp',32*1024*1024],['/data',128*1024*1024]]) {
 const st=fs.statfsSync(dir); assert.ok(st.blocks*st.bsize<=limit,`${dir} bounded tmpfs`);
 const mounts=fs.readFileSync('/proc/mounts','utf8').split('\n').find(l=>l.split(' ')[1]===dir); assert.match(mounts,/tmpfs/); for (const flag of ['nosuid','nodev','noexec']) assert.ok(mounts.includes(flag));
 const p=`${dir}/permitted`; fs.writeFileSync(p,'synthetic'); assert.equal(fs.readFileSync(p,'utf8'),'synthetic');
}
assert.equal(fs.existsSync('/var/run/docker.sock'),false);
assert.deepEqual(fs.readdirSync('/sys/class/net'),['lo']);
assert.notEqual(spawnSync('mount',['-t','tmpfs','tmpfs','/mnt']).status,0);
assert.notEqual(spawnSync('unshare',['-Ur','true']).status,0);
for (const host of ['10.0.0.1','169.254.169.254','172.17.0.1','192.168.0.1','1.1.1.1','::1']) {
 await new Promise((resolve,reject)=>{const s=net.connect({host,port:9});s.setTimeout(300);s.on('connect',()=>{s.destroy();reject(new Error(`unexpected reachability ${host}`));});s.on('error',resolve);s.on('timeout',()=>{s.destroy();resolve();});});
}
const server=net.createServer(s=>s.end('synthetic')); await new Promise(r=>server.listen(0,'127.0.0.1',r));
await new Promise((resolve,reject)=>{const s=net.connect(server.address().port,'127.0.0.1');s.on('data',b=>{assert.equal(b.toString(),'synthetic');s.end();resolve();});s.on('error',reject);});server.close();
console.log('PASS UID/caps/NNP/seccomp/rootfs/mount-denial/bounded-writes/no-socket/network-none/own-loopback');
const browser=spawnSync('/usr/bin/chromium',['--headless','--disable-gpu','--no-first-run','--user-data-dir=/data/browser','--dump-dom','about:blank'],{encoding:'utf8',timeout:15000,maxBuffer:65536});
console.log(JSON.stringify({browserExit:browser.status,signal:browser.signal,error:browser.error?.message,stderr:browser.stderr,stdout:browser.stdout}));
assert.notEqual(browser.status,0,'Revisit host gate: sandbox availability changed; require chrome://sandbox proof');
assert.match(browser.stderr,/No usable sandbox|Operation not permitted/);
console.log('BLOCKED: real sandbox-required Chromium startup; no unsafe fallback attempted');
