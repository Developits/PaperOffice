import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { requestJson, type RetryOptions } from './http.js';

export interface TokenProvider {
  getToken(): Promise<string>;
  validateToken?(token: string): Promise<void>;
}

export class StaticTokenProvider implements TokenProvider {
  constructor(private readonly token: string) {}
  async getToken(): Promise<string> { return this.token; }
}

export interface RefreshTokenConfig {
  readonly tokenUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly refreshToken: string;
  readonly retries?: number;
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
}

// Short-lived access tokens are fetched server-side. The refresh token is a
// mounted runtime secret and never enters source, model context or logs.
export class RefreshTokenProvider implements TokenProvider {
  private cached: string | null = null;
  private expiresAt = 0;

  constructor(private readonly config: RefreshTokenConfig, private readonly options: RetryOptions = {}) {}

  async getToken(): Promise<string> {
    if (this.cached !== null && Date.now() < this.expiresAt) return this.cached;
    const body = new URLSearchParams({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      refresh_token: this.config.refreshToken,
      grant_type: 'refresh_token',
    }).toString();
    const response = await requestJson<TokenResponse>({
      url: this.config.tokenUrl,
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      timeoutMs: 15_000,
    }, { retries: this.config.retries ?? 2, ...this.options });
    const token = response.body.access_token;
    if (token === undefined) throw new Error('ACCESS_TOKEN_MISSING');
    this.cached = token;
    this.expiresAt = Date.now() + Math.max(60, (response.body.expires_in ?? 300) - 60) * 1000;
    return token;
  }
}

export interface ServiceAccountCredentials {
  readonly client_email: string;
  readonly private_key: string;
  readonly token_uri?: string;
}

export interface ServiceAccountConfig {
  readonly credentials: ServiceAccountCredentials;
  readonly scopes: readonly string[];
  readonly tokenUrl?: string;
  readonly retries?: number;
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

// Signs an RS256 JWT assertion using Node's native crypto module and exchanges
// it for a short-lived Google OAuth2 access token (zero external dependencies).
export class ServiceAccountTokenProvider implements TokenProvider {
  private cached: string | null = null;
  private expiresAt = 0;
  private refreshing: Promise<string> | null = null;

  constructor(private readonly config: ServiceAccountConfig, private readonly options: RetryOptions = {}) {}

  async getToken(): Promise<string> {
    if (this.cached !== null && Date.now() < this.expiresAt) return this.cached;
    if (this.refreshing !== null) return this.refreshing;
    this.refreshing = this.refresh().catch(() => {
      throw new Error('SERVICE_ACCOUNT_AUTH_FAILED');
    }).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async refresh(): Promise<string> {
    const tokenUri = this.config.tokenUrl
      ?? this.config.credentials.token_uri
      ?? 'https://oauth2.googleapis.com/token';
    if (tokenUri !== 'https://oauth2.googleapis.com/token') throw new Error('UNTRUSTED_TOKEN_ENDPOINT');
    const startedAt = Date.now();
    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claimSet = base64Url(JSON.stringify({
      iss: this.config.credentials.client_email,
      scope: this.config.scopes.join(' '),
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    }));
    const unsigned = `${header}.${claimSet}`;
    const signer = createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const signature = base64Url(signer.sign(this.config.credentials.private_key));
    const assertion = `${unsigned}.${signature}`;

    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString();
    const response = await requestJson<TokenResponse>({
      url: tokenUri,
      redirect: 'error',
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      timeoutMs: 15_000,
    }, { retries: this.config.retries ?? 2, ...this.options });
    const token = response.body.access_token;
    const lifetime = response.body.expires_in;
    if (typeof token !== 'string' || !token.trim() || typeof lifetime !== 'number'
        || !Number.isFinite(lifetime) || lifetime <= 60 || lifetime > 3600
        || Date.now() >= startedAt + (lifetime - 60) * 1000) throw new Error('INVALID_TOKEN_RESPONSE');
    this.cached = token;
    this.expiresAt = startedAt + (lifetime - 60) * 1000;
    return token;
  }
}

export async function loadServiceAccountProvider(
  keyFilePath: string,
  scopes: readonly string[],
  options: RetryOptions = {},
): Promise<ServiceAccountTokenProvider> {
  let raw: Partial<ServiceAccountCredentials>;
  try {
    raw = JSON.parse(await readFile(keyFilePath, 'utf8')) as Partial<ServiceAccountCredentials>;
    if (raw === null || typeof raw !== 'object') throw new Error();
  } catch { throw new Error('INVALID_SERVICE_ACCOUNT_KEY'); }
  if (typeof raw.client_email !== 'string' || typeof raw.private_key !== 'string') {
    throw new Error('INVALID_SERVICE_ACCOUNT_KEY');
  }
  return new ServiceAccountTokenProvider({
    credentials: {
      client_email: raw.client_email,
      private_key: raw.private_key,
      ...(raw.token_uri !== undefined ? { token_uri: raw.token_uri } : {}),
    },
    scopes,
  }, options);
}
