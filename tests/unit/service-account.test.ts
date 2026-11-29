import { generateKeyPairSync } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { ServiceAccountTokenProvider, loadServiceAccountProvider } from '../../src/adapters/google-auth.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('sanitizes malformed key file errors without echoing JSON contents', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'auth-'));
  try {
    await writeFile(join(dir, 'key'), '{SECRET_BAD_JSON');
    await expect(loadServiceAccountProvider(join(dir, 'key'), ['scope'])).rejects.toThrow('INVALID_SERVICE_ACCOUNT_KEY');
  } finally { await rm(dir, { recursive: true }); }
});
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const credentials = { client_email: 'synthetic@example.iam.gserviceaccount.com', private_key: privateKey };
afterEach(() => vi.restoreAllMocks());
it('singleflights refresh and refreshes before expiry', async () => {
  let now = 1000000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  let calls = 0;
  const fetchImpl: typeof fetch = async (_url, init) => {
    expect(init?.redirect).toBe('error');
    calls++;
    return Response.json({ access_token: `synthetic-${calls}`, expires_in: 120 });
  };
  const provider = new ServiceAccountTokenProvider({ credentials, scopes: ['scope'] }, { fetchImpl });
  expect(await Promise.all([provider.getToken(), provider.getToken()])).toEqual(['synthetic-1', 'synthetic-1']);
  expect(calls).toBe(1);
  now += 61000;
  expect(await provider.getToken()).toBe('synthetic-2');
});
it('rejects an untrusted credential token endpoint without transport', async () => {
  const fetchImpl = vi.fn();
  const provider = new ServiceAccountTokenProvider({ credentials: { ...credentials, token_uri: 'https://attacker.invalid/token' }, scopes: ['scope'] }, { fetchImpl });
  await expect(provider.getToken()).rejects.toThrow('SERVICE_ACCOUNT_AUTH_FAILED');
  expect(fetchImpl).not.toHaveBeenCalled();
});
it('sanitizes signing failures', async () => {
  const provider = new ServiceAccountTokenProvider({ credentials: { ...credentials, private_key: 'secret-invalid-key' }, scopes: ['scope'] });
  await expect(provider.getToken()).rejects.toThrow('SERVICE_ACCOUNT_AUTH_FAILED');
});
it('rejects short or invalid expiry rather than caching beyond expiry and permits recovery', async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => Response.json(++calls === 1 ? { access_token: 'synthetic', expires_in: 1 } : { access_token: 'recovered', expires_in: 3600 });
  const provider = new ServiceAccountTokenProvider({ credentials, scopes: ['scope'] }, { fetchImpl });
  await expect(provider.getToken()).rejects.toThrow('SERVICE_ACCOUNT_AUTH_FAILED');
  expect(await provider.getToken()).toBe('recovered');
});
