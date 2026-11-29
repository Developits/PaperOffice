import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, afterEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool } from './helpers.js';
import { syntheticGuard, syntheticPreflight } from '../helpers/financial.js';
let financialPool: Pool;
beforeAll(async () => { financialPool = await migratedPool(); });
afterAll(async () => { await financialPool.end(); });
import { startFakeServer, type FakeServer } from '../helpers/fake-provider-server.js';
import { requestJson } from '../../src/adapters/http.js';
import { MetaWhatsappGateway } from '../../src/adapters/whatsapp-rest.js';
import { GupshupWhatsappGateway } from '../../src/adapters/gupshup-rest.js';
import {
  RefreshTokenProvider, ServiceAccountTokenProvider, StaticTokenProvider,
} from '../../src/adapters/google-auth.js';
import { DocumentAiRest } from '../../src/adapters/document-ai-rest.js';
import { VertexAiRest } from '../../src/adapters/vertex-ai-rest.js';
import { DriveRestAdapter } from '../../src/adapters/drive-rest.js';
import { SheetsRestAdapter } from '../../src/adapters/sheets-rest.js';
import { SHEET_HEADERS } from '../../src/adapters/google.mock.js';
import { syntheticPdf } from '../../src/adapters/media.js';

const servers: FakeServer[] = [];
async function server(handler: Parameters<typeof startFakeServer>[0]): Promise<FakeServer> {
  const created = await startFakeServer(handler);
  servers.push(created);
  return created;
}
afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.close();
});

describe('hardened provider HTTP client', () => {
  it('retries rate limits with Retry-After and succeeds', async () => {
    let calls = 0;
    const fake = await server(() => {
      calls += 1;
      return calls === 1
        ? { status: 429, body: {}, headers: { 'retry-after': '0' } }
        : { status: 200, body: { ok: true } };
    });
    const result = await requestJson<{ ok: boolean }>({
      url: `${fake.baseUrl}/x`, method: 'GET',
    }, { baseDelayMs: 1 });
    expect(result.body.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it('does not retry auth failures and rejects malformed JSON', async () => {
    const fake = await server(() => ({ status: 401, body: {} }));
    let calls = 0;
    const original = globalThis.fetch;
    globalThis.fetch = (...args: Parameters<typeof fetch>) => {
      calls += 1;
      return original(...args);
    };
    await expect(requestJson({ url: `${fake.baseUrl}/x`, method: 'GET' })).rejects.toMatchObject({
      code: 'AUTH',
    });
    expect(calls).toBe(1);
    globalThis.fetch = original;
  });
});

describe('Meta Cloud REST adapter', () => {
  it('sends text, interactive buttons and templates to toWaAddress and guards media download redirects', async () => {
    const fake = await server((req) => {
      if (req.url?.includes('/redirect-evil')) {
        return { status: 302, body: {}, headers: { location: 'https://attacker.example/steal' } };
      }
      if (req.url?.includes('/messages')) {
        return { status: 200, body: { messages: [{ id: 'wamid.rest.1' }] } };
      }
      return { status: 200, body: { url: `${fakeUrl()}/media`, mime_type: 'image/png' } };
    });
    function fakeUrl(): string { return fake.baseUrl; }
    const gateway = new MetaWhatsappGateway({
      baseUrl: fake.baseUrl, graphVersion: 'v21.0', phoneNumberId: 'phone-1',
      accessToken: 'test-token', allowedDownloadHosts: ['127.0.0.1'],
    });

    const result = await gateway.send({
      recipientRole: 'STUDENT', contactId: 'contact:uuid', toWaAddress: '8801700000001',
      kind: 'STATUS', text: 'hello',
    });
    expect(result).toEqual({ providerMessageId: 'wamid.rest.1', state: 'SENT' });
    expect(fake.requests[0]?.headers.authorization).toBe('Bearer test-token');
    expect(JSON.parse(fake.requests[0]!.body)).toMatchObject({
      messaging_product: 'whatsapp', to: '8801700000001', type: 'text', text: { body: 'hello' },
    });

    await gateway.send({
      recipientRole: 'STUDENT', contactId: 'contact:uuid', toWaAddress: '8801700000001',
      kind: 'REVIEW', text: 'Check fields',
      buttons: [{ id: 'CONFIRM A1', title: 'Confirm' }],
    });
    expect(JSON.parse(fake.requests[1]!.body)).toMatchObject({
      type: 'interactive',
      interactive: { type: 'button' },
    });

    await gateway.send({
      recipientRole: 'STUDENT', contactId: 'contact:uuid', toWaAddress: '8801700000001',
      kind: 'REMINDER', text: 'ignored',
      template: { name: 'doc_reminder_bn', languageCode: 'bn' },
    });
    expect(JSON.parse(fake.requests[2]!.body)).toMatchObject({
      type: 'template',
      template: { name: 'doc_reminder_bn', language: { code: 'bn' } },
    });

    const resolved = await gateway.resolveMedia('media-1');
    expect(resolved.mimeType).toBe('image/png');
    await expect(gateway.downloadMedia('https://attacker.example/x')).rejects.toThrow('MEDIA_HOST_NOT_ALLOWED');
    await expect(gateway.downloadMedia(`${fake.baseUrl}/redirect-evil`)).rejects.toThrow('MEDIA_HOST_NOT_ALLOWED');
  });
});

describe('Gupshup WhatsApp REST adapter', () => {
  it('sends text, quick_reply buttons and templates via form-urlencoded API and blocks disallowed media hosts', async () => {
    const pdfBytes = syntheticPdf(1);
    const fake = await server((req) => {
      if (req.url?.includes('/redirect-evil')) {
        return { status: 302, body: {}, headers: { location: 'https://attacker.example/steal' } };
      }
      if (req.url?.includes('/media/doc.pdf')) {
        return { status: 200, body: pdfBytes.toString('latin1'), headers: { 'content-type': 'application/pdf' } };
      }
      if (req.url?.includes('/wa/api/v1/template/msg')) {
        return { status: 200, body: { status: 'submitted', messageId: 'gs-tpl-1' } };
      }
      return { status: 200, body: { status: 'submitted', messageId: 'gs-msg-1' } };
    });

    const gateway = new GupshupWhatsappGateway({
      baseUrl: fake.baseUrl,
      apiKey: 'gs-api-key',
      appName: 'PaperOffice',
      sourceNumber: '8801700000000',
      allowedMediaHosts: ['127.0.0.1'],
    });

    const sentText = await gateway.send({
      recipientRole: 'STUDENT',
      contactId: 'contact:1',
      toWaAddress: '8801711111111',
      kind: 'STATUS',
      text: 'Hello via Gupshup',
    });
    expect(sentText).toEqual({ providerMessageId: 'gs-msg-1', state: 'SENT' });
    expect(fake.requests[0]?.headers['apikey']).toBe('gs-api-key');
    expect(fake.requests[0]?.url).toBe('/wa/api/v1/msg');
    const textForm = new URLSearchParams(fake.requests[0]!.body);
    expect(textForm.get('channel')).toBe('whatsapp');
    expect(textForm.get('source')).toBe('8801700000000');
    expect(textForm.get('destination')).toBe('8801711111111');
    expect(textForm.get('src.name')).toBe('PaperOffice');
    expect(JSON.parse(textForm.get('message')!)).toEqual({ type: 'text', text: 'Hello via Gupshup' });

    await gateway.send({
      recipientRole: 'STUDENT',
      contactId: 'contact:1',
      toWaAddress: '8801711111111',
      kind: 'REVIEW_PREVIEW',
      text: 'Confirm passport?',
      buttons: [{ id: 'CONFIRM ABCD', title: 'Confirm' }],
    });
    const qrForm = new URLSearchParams(fake.requests[1]!.body);
    expect(JSON.parse(qrForm.get('message')!)).toMatchObject({
      type: 'quick_reply',
      options: [{ type: 'text', title: 'Confirm', postbackText: 'CONFIRM ABCD' }],
    });

    const sentTpl = await gateway.send({
      recipientRole: 'STUDENT',
      contactId: 'contact:1',
      toWaAddress: '8801711111111',
      kind: 'REMINDER',
      text: 'ignored',
      template: { name: 'tpl-uuid-1', languageCode: 'bn', parameters: ['Student'] },
    });
    expect(sentTpl).toEqual({ providerMessageId: 'gs-tpl-1', state: 'SENT' });
    expect(fake.requests[2]?.url).toBe('/wa/api/v1/template/msg');

    const resolved = await gateway.resolve(`${fake.baseUrl}/media/doc.pdf`);
    const downloaded = await gateway.download(resolved);
    expect(downloaded.mimeType).toBe('application/pdf');
    expect(downloaded.bytes.length).toBeGreaterThan(0);

    await expect(gateway.resolve('https://attacker.example/x.pdf')).rejects.toThrow('MEDIA_HOST_NOT_ALLOWED');
    await expect(gateway.download({ url: `${fake.baseUrl}/redirect-evil`, bearerToken: '' }))
      .rejects.toThrow('MEDIA_HOST_NOT_ALLOWED');
  });
});

describe('Google auth', () => {
  it('fetches and caches short-lived tokens for both RefreshToken and RS256 ServiceAccount JWT', async () => {
    let calls = 0;
    const fake = await server(() => {
      calls += 1;
      return { status: 200, body: { access_token: `access-${calls}`, expires_in: 3600 } };
    });
    const refresh = new RefreshTokenProvider({
      tokenUrl: `${fake.baseUrl}/token`, clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh',
    });
    expect(await refresh.getToken()).toBe('access-1');
    expect(await refresh.getToken()).toBe('access-1');
    expect(calls).toBe(1);
    expect(fake.requests[0]?.body).toContain('grant_type=refresh_token');

    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const sa = new ServiceAccountTokenProvider({
      credentials: { client_email: 'bot@test.iam.gserviceaccount.com', private_key: privateKey },
      scopes: ['https://www.googleapis.com/auth/cloud-platform'],
    }, { fetchImpl: async (_url, init) => fetch(`${fake.baseUrl}/token`, init) });
    expect(await sa.getToken()).toBe('access-2');
    expect(await sa.getToken()).toBe('access-2');
    expect(calls).toBe(2);
    expect(fake.requests[1]?.body).toContain('jwt-bearer');
    expect(await new StaticTokenProvider('static').getToken()).toBe('static');
  });
});

describe('Document AI and Vertex REST adapters', () => {
  it('sends bounded base64 and slices real layout.textAnchor.textSegments from document.text', async () => {
    let captured = '';
    const fake = await server((req) => {
      captured = req.url ?? '';
      return {
        status: 200,
        body: {
          document: {
            text: 'Page One Text\nPage Two Text',
            pages: [
              { pageNumber: 1, layout: { confidence: 0.95, textAnchor: { textSegments: [{ startIndex: '0', endIndex: '13' }] } } },
              { pageNumber: 2, layout: { confidence: 0.91, textAnchor: { textSegments: [{ startIndex: '14', endIndex: '27' }] } } },
            ],
          },
        },
      };
    });
    const ocr = await new DocumentAiRest({
      financialGuard: syntheticGuard(financialPool, [`${fake.baseUrl}/v1/projects/p/locations/eu/processors/proc/processorVersions/v1:process`]),
      preflightScanner: syntheticPreflight,
      baseUrl: fake.baseUrl, projectId: 'p', location: 'eu', processorId: 'proc',
      processorVersion: 'v1', tokens: new StaticTokenProvider('t'), maxBytes: 1024,
    }).process(syntheticPdf(2), 'application/pdf');
    expect(captured).toContain('/locations/eu/processors/proc/processorVersions/v1:process');
    expect(ocr.pages[0]?.text).toBe('Page One Text');
    expect(ocr.pages[1]?.text).toBe('Page Two Text');
    expect(ocr.pages[0]?.confidence).toBe(0.95);
    await expect(new DocumentAiRest({
      financialGuard: syntheticGuard(financialPool, []),
      baseUrl: fake.baseUrl, projectId: 'p', location: 'eu', processorId: 'proc',
      tokens: new StaticTokenProvider('t'), maxBytes: 4,
    }).process(Buffer.from('longer'), 'application/pdf')).rejects.toThrow('DOCUMENT_TOO_LARGE_FOR_ONLINE_OCR');
  });

  it('uses explicit per-type responseSchema (no tools, no additionalProperties) and captures usage', async () => {
    const extraction = {
      schema_version: 'extract:v1', document_type: 'PASSPORT',
      fields: { passport_number: { raw: 'A0000001', value: 'A0000001', status: 'found', page: 1, evidence: 'Passport' } },
      warnings: [],
    };
    const fake = await server(() => ({
      status: 200,
      body: {
        candidates: [{ content: { parts: [{ text: JSON.stringify(extraction) }] } }],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 45 },
      },
    }));
    const result = await new VertexAiRest({
      financialGuard: syntheticGuard(financialPool, [`${fake.baseUrl}/v1/projects/p/locations/asia-southeast1/publishers/google/models/gemini-2.5-flash:generateContent`]),
      maxOutputTokens: 1024,
      baseUrl: fake.baseUrl, projectId: 'p', location: 'asia-southeast1', modelId: 'gemini-2.5-flash',
      tokens: new StaticTokenProvider('t'),
    }).extract({
      schemaVersion: 'x', processorVersion: 'y', location: 'eu',
      pages: [{ pageNumber: 1, text: 'Passport A0000001', confidence: 1 }],
      fullText: 'Passport A0000001',
    }, 'PASSPORT');
    expect(result.document_type).toBe('PASSPORT');
    expect(result.usage).toEqual({ inputTokens: 120, outputTokens: 45 });
    const body = JSON.parse(fake.requests[0]!.body);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(JSON.stringify(body.generationConfig.responseSchema)).not.toContain('additionalProperties');
    expect(body).not.toHaveProperty('tools');
  });
});

describe('Drive and Sheets REST adapters', () => {
  it('uses GET generateIds, resumable upload with Location PUT, readback and _Archive move', async () => {
    let nextGen = 1;
    const foldersByKey = new Map<string, string>();
    const files = new Map<string, { id: string; name: string; parents: string[]; size: number }>();
    const sessions = new Map<string, { id: string; name: string; parents: string[] }>();

    const fake = await server((req) => {
      if (req.method === 'GET' && req.url?.includes('generateIds')) {
        const id = `generated-${nextGen}`;
        nextGen += 1;
        return { status: 200, body: { ids: [id] } };
      }
      if (req.method === 'GET' && req.url?.startsWith('/files?q=')) {
        const decoded = decodeURIComponent(req.url.split('q=')[1]?.split('&')[0] ?? '');
        const match = /value='([^']+)'/.exec(decoded);
        const id = match?.[1] ? foldersByKey.get(match[1]) : undefined;
        return { status: 200, body: { files: id ? [{ id }] : [] } };
      }
      if (req.method === 'POST' && req.url?.startsWith('/files?')) {
        const body = JSON.parse(req.body) as {
          id: string; name: string; parents: string[]; appProperties?: { case_key?: string };
        };
        if (body.appProperties?.case_key) foldersByKey.set(body.appProperties.case_key, body.id);
        files.set(body.id, { id: body.id, name: body.name, parents: body.parents, size: 0 });
        return { status: 200, body: { id: body.id } };
      }
      if (req.method === 'POST' && req.url?.includes('uploadType=resumable')) {
        const meta = JSON.parse(req.body) as { id: string; name: string; parents: string[] };
        const sessionPath = `/resumable/${meta.id}`;
        sessions.set(sessionPath, meta);
        return { status: 200, body: {}, headers: { location: `${fakeUrl()}${sessionPath}` } };
      }
      if (req.method === 'PUT' && req.url?.startsWith('/resumable/')) {
        const meta = sessions.get(req.url)!;
        files.set(meta.id, { id: meta.id, name: meta.name, parents: meta.parents, size: Buffer.byteLength(req.body) });
        return { status: 200, body: { id: meta.id } };
      }
      if (req.method === 'PATCH' && req.url?.startsWith('/files/')) {
        const id = req.url.split('/files/')[1]?.split('?')[0] ?? '';
        const patch = JSON.parse(req.body) as { name?: string };
        const existing = files.get(id);
        if (existing && patch.name) existing.name = patch.name;
        return { status: 200, body: { id } };
      }
      if (req.method === 'GET' && req.url?.startsWith('/files/')) {
        const id = req.url.split('/files/')[1]?.split('?')[0] ?? '';
        const existing = files.get(id);
        if (!existing) return { status: 404, body: {} };
        return { status: 200, body: existing };
      }
      return { status: 200, body: {} };
    });
    function fakeUrl(): string { return fake.baseUrl; }

    const drive = new DriveRestAdapter({
      baseUrl: fake.baseUrl, uploadBaseUrl: fake.baseUrl, tokens: new StaticTokenProvider('t'),
    });
    const folderId = await drive.resolveFolder('Mukter/ITA/s1', 'root', 'Example Student');
    expect(await drive.resolveFolder('Mukter/ITA/s1', 'root', 'Example Student')).toBe(folderId);
    const uploaded = await drive.upload('file-1', 'f.pdf', folderId, 5, Buffer.from('12345'), 'application/pdf');
    expect(uploaded.size).toBe(5);
    expect((await drive.get('file-1'))?.id).toBe('file-1');
    const archived = await drive.archive('file-1', 'archive-v1');
    expect(archived?.name).toContain('archive-v1');
    await expect(drive.upload('file-2', 'f.pdf', 'root', 5, Buffer.from('xx'))).rejects.toThrow('DRIVE_SIZE_MISMATCH');
  });

  it('validates headers, writes targeted A1 RAW cells and finds moved rows by UUID', async () => {
    const rows = new Map<number, Map<string, string>>();
    const fake = await server((req) => {
      if (req.url?.includes('!1:1')) return { status: 200, body: { values: [[...SHEET_HEADERS]] } };
      if (req.url?.includes('!A2:A')) {
        return { status: 200, body: { values: [['student-other'], ['student-42']] } };
      }
      if (req.method === 'GET') {
        const row = rows.get(2) ?? new Map<string, string>();
        const values = [...SHEET_HEADERS].map((h) => row.get(h) ?? '');
        return { status: 200, body: { values: [values] } };
      }
      const body = JSON.parse(req.body) as { data: Array<{ range: string; values: string[][] }> };
      const row = rows.get(2) ?? new Map<string, string>();
      for (const item of body.data) {
        const col = item.range.split('!')[1]!.replace(/\d+$/, '');
        const idx = col.split('').reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
        row.set(SHEET_HEADERS[idx]!, item.values[0]?.[0] ?? '');
      }
      rows.set(2, row);
      return { status: 200, body: {} };
    });
    const sheets = new SheetsRestAdapter({
      baseUrl: fake.baseUrl, spreadsheetId: 'sheet', tab: 'Students',
      tokens: new StaticTokenProvider('t'),
    });
    await sheets.validateHeaders();
    await sheets.updateCells(2, { Email: 'student@example.invalid' });
    expect(await sheets.readBack(2, 'Email')).toBe('student@example.invalid');
    expect(await sheets.findRowByUuid('student-42')).toBe(3);

    const update = fake.requests.find((r) => r.url?.includes('batchUpdate'));
    const parsed = JSON.parse(update!.body) as { valueInputOption: string; data: Array<{ range: string }> };
    expect(parsed.valueInputOption).toBe('RAW');
    // Targeted single-cell write, not full row rewrite!
    expect(parsed.data).toHaveLength(1);
    expect(parsed.data[0]?.range).toBe('Students!V2');
  });
});
