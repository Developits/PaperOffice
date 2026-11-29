import { createHmac } from 'node:crypto';
import { createApp } from '/app/dist/app.js';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { reserveStaging, releaseStaging, reconcileStaging } from '/app/dist/repositories/staging-quota.js';
import { createPool } from '/app/dist/repositories/db.js';
import { applyMigrations } from '/app/dist/repositories/migrations.js';
import { handleInboundMessage } from '/app/dist/conversation/messages.js';
import { loadConfig } from '/app/dist/config.js';
import { startBoss, stopBoss } from '/app/dist/jobs/boss.js';
import { publishRef } from '/app/dist/jobs/dispatcher.js';
import { IsolatedScanner } from '/app/dist/security/isolated-scanner.js';
import { EncryptedFilesystemStorage } from '/app/dist/adapters/storage.encrypted.js';

const [name, expected] = process.argv.slice(2);
const pool = createPool(process.env.DATABASE_URL, 2);
const key = await readFile('/synthetic/key');
const openwa = process.env.OPENWA_NATIVE_VERIFY === 'true';
const sender = openwa ? '12345678900' : 'synthetic-only';
const chat = `${sender}@c.us`;
const config = loadConfig(openwa ? { ...process.env, WHATSAPP_PROVIDER: 'openwa', OPENWA_SESSION_ID: 'synthetic', OPENWA_WEBHOOK_SECRET: 'synthetic-hook', LIVE_PILOT_WA_ALLOWLIST: sender } : process.env);
const ctx = { waHmacKey: key, fieldKey: key, tokenKey: key, keyVersion: 1, now: new Date().toISOString(), sensitiveMediaEnabled: true };
const app = openwa ? createApp({ config, pool, waHmacKey: key, fieldKey: key, adminAllowlist: [], now: () => ctx.now }) : null;
const post = async (message, valid = true) => {
  const body = JSON.stringify({ event: 'message.received', sessionId: 'synthetic', payload: { message } });
  return app.request('/webhooks/openwa', { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-openwa-signature': `sha256=${createHmac('sha256', valid ? 'synthetic-hook' : 'wrong').update(body).digest('hex')}` } });
};
let server;
let boss;
try {
  await applyMigrations(pool, '/app/migrations');
  if (name === 'init') {
    for (const [i, text] of ['START', 'PRIVACY_ACK', 'CONSENT_SENSITIVE'].entries()) {
      if (openwa) assert.equal((await post({ id: `false_${chat}_SETUP${i}`, from: chat, type: 'chat', body: text, fromMe: false })).status, 200);
      else await handleInboundMessage(pool, ctx, { kind: 'message', messageId: `setup-${i}`, from: sender, timestamp: ctx.now, type: 'text', text });
    }
    await pool.query("UPDATE applications SET status='AWAITING_OWNER_APPROVAL'");
    console.log(JSON.stringify({ initialized: true }));
  } else {
    const bytes = await readFile(`/fixtures/${name}`);
    const mime = name.endsWith('.png') ? 'image/png' : name.endsWith('.jpg') ? 'image/jpeg' : 'application/pdf';
    let gets = 0;
    let mediaClosed = false; let sentBytes = 0;
    const timers = [];
    let unexpectedCalls = 0;
    const messageId = openwa ? `false_${chat}_${Buffer.from(name).toString('hex')}` : `deployed-${name}`;
    const nativeMessage = { id: messageId, from: chat, chatId: chat, type: mime.startsWith('image/') ? 'image' : 'document', isMedia: true, mimetype: mime, filename: name, fromMe: false,
      body: '', content: '', t: 1, timestamp: 1, to: '99999999999@c.us', self: 'in', ack: 1,
      sender: { id: chat }, chat: { id: chat, isGroup: false, contact: { id: chat } },
      isGroupMsg: false, isNotification: false, isQuotedMsgAvailable: false };
    server = createServer((req, res) => {
      if (openwa) {
        if (req.headers['x-api-key'] !== 'synthetic-only') { unexpectedCalls++; res.writeHead(403).end(); return; }
        if (req.method === 'GET' && req.url === `/api/messages/get?messageId=${encodeURIComponent(messageId)}`) {
          gets++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ success: true, data: nativeMessage })); return;
        }
        if (req.method === 'POST' && req.url === '/api/media/decrypt') {
          gets++; const chunks = []; req.on('data', chunk => chunks.push(chunk)); req.on('end', () => {
            assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), { message: nativeMessage });
            res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ success: true, data: `data:${mime};base64,${bytes.toString('base64')}` }));
          }); return;
        }
        unexpectedCalls++; res.writeHead(500).end(); return;
      }
      if (req.method !== 'GET') { unexpectedCalls++; res.writeHead(500).end(); return; }
      gets++;
      if (req.url === `/v21.0/${name}`) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ url: `http://127.0.0.1:18991/media`, mime_type: mime }));
      } else if (req.url === '/media') {
        res.on('close', () => { mediaClosed = true; for (const timer of timers) clearInterval(timer); });
        if (name === 'download-header.pdf') {
          res.setHeader('content-length', bytes.length); res.flushHeaders();
          timers.push(setTimeout(() => { sentBytes += bytes.length; res.end(bytes); }, 500));
        } else if (name === 'download-chunked.pdf') {
          res.flushHeaders();
          timers.push(setInterval(() => { const chunk = Buffer.alloc(65536, 32); sentBytes += chunk.length; res.write(chunk); if (sentBytes >= 4194304) res.end(); }, 5));
        } else if (name === 'download-gzip.pdf') {
          const encoded = gzipSync(bytes); res.setHeader('content-encoding', 'gzip'); res.setHeader('content-length', encoded.length); sentBytes = encoded.length; res.end(encoded);
        } else if (name === 'download-stalled.pdf') { res.flushHeaders(); }
        else res.end(bytes);
      }
      else { unexpectedCalls++; res.writeHead(404).end(); }
    });
    await new Promise((resolve) => server.listen(18991, '127.0.0.1', resolve));
    const storage = new EncryptedFilesystemStorage('/staging');
    const keysBefore = await storage.listKeys();
    const injected = [];
    if (name === 'quota.png') {
      for (let i = 0; i < 2; i++) injected.push(await reserveStaging(pool, '/staging', { globalBytes: 1073741824, globalFiles: 100, contactBytes: 1073741824, contactFiles: 100, minFreeBytes: 0 }, { contactId: 'synthetic-quota', bytes: 1, key: `quota/${i}` }));
    }
    if (openwa) {
      // A staging-only selection must suppress extraction even outside the owner gate.
      if (name === 'valid.png') await pool.query("UPDATE applications SET status='COLLECTING'");
      const before = Number((await pool.query('SELECT count(*) FROM jobs')).rows[0].count);
      assert.equal((await post(nativeMessage, false)).status, 403);
      assert.equal((await post({ ...nativeMessage, id: 'false_19999999999@c.us_DENIED', from: '19999999999@c.us', chatId: '19999999999@c.us' })).status, 200);
      assert.equal(Number((await pool.query('SELECT count(*) FROM jobs')).rows[0].count), before, 'invalid signature and nonallowlisted sender cannot create jobs');
      assert.equal((await post(nativeMessage)).status, 200);
      assert.equal((await post(nativeMessage)).status, 200);
    } else {
      const outcome = await handleInboundMessage(pool, ctx, { kind: 'message', messageId, from: sender, timestamp: ctx.now, type: 'document', mediaId: name, mimeType: mime });
      assert.equal(outcome.kind, 'MEDIA_STAGED');
    }
    const job = (await pool.query('SELECT * FROM jobs WHERE idempotency_key=$1', [`inbound:${messageId}`])).rows[0];
    assert.ok(job.document_id);
    if (openwa) {
      assert.equal(Number((await pool.query('SELECT count(*) FROM jobs WHERE idempotency_key=$1', [`inbound:${messageId}`])).rows[0].count), 1);
      if (name === 'consent-denied.png') assert.equal((await post({ id: `false_${chat}_WITHDRAW`, from: chat, type: 'chat', body: 'STOP', fromMe: false })).status, 200);
    }
    boss = await startBoss(loadConfig());
    await publishRef(boss, { jobId: job.id, applicationId: job.application_id, documentId: job.document_id, operation: 'ingest' });
    let row;
    for (let i = 0; i < 200; i++) {
      row = (await pool.query(`SELECT j.state AS job_state, j.attempt_count, j.last_error_code, d.state, dp.scan_status, dp.staging_key
        FROM jobs j JOIN documents d ON d.id=j.document_id JOIN document_parts dp ON dp.document_id=d.id WHERE j.id=$1`, [job.id])).rows[0];
      if (['SUCCEEDED', 'RETRY', 'DEAD'].includes(row.job_state)) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(gets, name === 'quota.png' || expected === 'BLOCKED' ? 0 : 2, 'quota/withdrawal must deny before provider access; admitted worker resolves and downloads');
    for (const reservation of injected) await releaseStaging(pool, reservation.id);
    assert.equal(unexpectedCalls, 0);
    if (expected === 'STAGED') {
      assert.equal(row.job_state, 'SUCCEEDED'); assert.equal(row.state, 'STAGED'); assert.equal(row.scan_status, 'PASSED');
      assert.deepEqual(await storage.read(row.staging_key, key), bytes);
      const raw = await readFile(`/staging/${row.staging_key}`);
      assert.notDeepEqual(raw, bytes);
    } else if (expected === 'QUARANTINED') {
      assert.equal(row.job_state, 'SUCCEEDED'); assert.equal(row.state, 'QUARANTINED'); assert.equal(row.scan_status, 'QUARANTINED'); assert.equal(row.staging_key, null);
    } else if (expected === 'BLOCKED') {
      assert.equal(row.job_state, 'SUCCEEDED'); assert.equal(row.state, 'RECEIVED'); assert.equal(row.scan_status, 'PENDING'); assert.equal(row.staging_key, null);
      const documentsBeforeDenial = Number((await pool.query('SELECT count(*) FROM documents')).rows[0].count);
      assert.equal((await post({ ...nativeMessage, id: `false_${chat}_DENIEDCONSENT` })).status, 200);
      assert.equal(Number((await pool.query('SELECT count(*) FROM documents')).rows[0].count), documentsBeforeDenial, 'withdrawn consent must not admit another document');
    } else {
      assert.equal(row.job_state, 'RETRY'); assert.equal(row.state, 'RECEIVED'); assert.equal(row.scan_status, 'PENDING'); assert.equal(row.staging_key, null);
    }
    if (name.startsWith('download-')) {
      for (let i = 0; i < 40 && !mediaClosed; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(mediaClosed, true, 'worker cancels rejected/timed-out HTTP response');
      if (name === 'download-header.pdf') assert.equal(sentBytes, 0, 'reject header before fixture sends body');
      if (name === 'download-chunked.pdf') assert.ok(sentBytes < 4194304, 'stop producer before full stream');
    }
    if (expected === 'RETRY' && name !== 'quota.png') {
      // Synthetic clock advance after terminal worker readback, never a live lease.
      await pool.query("UPDATE staging_reservations SET expires_at=now()-interval '1 second' WHERE state='PENDING'");
      await reconcileStaging(pool, storage); await reconcileStaging(pool, storage);
    }
    if (openwa && ['STAGED', 'QUARANTINED'].includes(expected)) {
      assert.equal((await post(nativeMessage)).status, 200);
      await publishRef(boss, { jobId: job.id, applicationId: job.application_id, documentId: job.document_id, operation: 'ingest' });
      await new Promise(resolve => setTimeout(resolve, 1500));
      assert.equal((await pool.query('SELECT attempt_count FROM jobs WHERE id=$1', [job.id])).rows[0].attempt_count, 1, 'completed job replay must not reprocess');
      assert.equal(gets, 2, 'replay must not refetch/decrypt');
    }
    const quota = (await pool.query("SELECT state,count(*)::int AS files,sum(reserved_bytes)::text AS bytes FROM staging_reservations GROUP BY state ORDER BY state")).rows;
    const keysAfter = await storage.listKeys();
    assert.equal(keysAfter.length, keysBefore.length + (expected === 'STAGED' ? 1 : 0), 'no rejected/orphan plaintext or encrypted object may appear');
    const forbidden = {};
    for (const table of ['extractions', 'sync_jobs', 'sheet_rows', 'drive_folders']) {
      forbidden[table] = Number((await pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
      assert.equal(forbidden[table], 0);
    }
    assert.equal(Number((await pool.query("SELECT count(*) FROM jobs WHERE kind IN ('extract','sync')")).rows[0].count), 0);
    if (openwa && name === 'valid.png') {
      assert.equal((await pool.query('SELECT status FROM applications')).rows[0].status, 'COLLECTING');
      await pool.query("UPDATE applications SET status='AWAITING_OWNER_APPROVAL'");
    }
    assert.equal((await pool.query('SELECT status FROM applications')).rows[0].status, 'AWAITING_OWNER_APPROVAL');
    const expectedReason = { 'malformed.pdf': 'PDF_VALIDATION_FAILED', 'compressed.pdf': 'TOO_MANY_PAGES', 'encrypted.pdf': 'CORRUPT_OR_ENCRYPTED', 'eicar.pdf': 'MALWARE_SIGNATURE', 'oversize.pdf': 'OVERSIZE', 'huge.png': 'IMAGE_VALIDATION_FAILED', 'budget.png': 'IMAGE_VALIDATION_FAILED', 'malformed.png': 'IMAGE_VALIDATION_FAILED', 'truncated.jpg': 'IMAGE_VALIDATION_FAILED', 'decoded-overflow.png': 'IMAGE_VALIDATION_FAILED' }[name];
    let transportReason = null;
    if (expectedReason) {
      const verdict = await new IsolatedScanner({ socketPath: process.env.SCANNER_SOCKET_PATH, maxBytes: 1048576, maxPages: 2 }).scan(bytes, mime);
      assert.equal(verdict.reason, expectedReason, 'independent transport readback must classify the unsafe fixture');
      transportReason = verdict.reason;
    }
    console.log(JSON.stringify({ fixture: name, transportReason, mediaClosed, sentBytes, expected, ...row, gets, unexpectedCalls, noExtractionOrSync: true, stagingObjectDelta: keysAfter.length - keysBefore.length, encryptedRoundtrip: expected === 'STAGED', quota, forbidden }));
  }
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (boss) await stopBoss(boss);
  await pool.end();
}
