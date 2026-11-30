export type ProviderErrorCode =
  | 'NETWORK' | 'TIMEOUT' | 'AUTH' | 'RATE_LIMIT' | 'SERVER' | 'INVALID_INPUT' | 'UNKNOWN';

export class ProviderHttpError extends Error {
  readonly code: ProviderErrorCode;
  readonly status: number | null;
  readonly retryAfterMs: number | null;

  constructor(code: ProviderErrorCode, message: string, status: number | null, retryAfterMs: number | null) {
    super(message);
    this.name = 'ProviderHttpError';
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface ProviderRequest {
  /** Paid non-idempotent calls may retry explicit throttling, never uncertain delivery. */
  readonly retryOnlyRateLimit?: boolean;
  readonly authorizeAttempt?: () => Promise<void>;
  readonly url: string;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH';
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body?: string | Buffer | undefined;
  readonly timeoutMs?: number | undefined;
  readonly redirect?: 'follow' | 'error' | 'manual' | undefined;
}

export interface ProviderResponse<T> {
  readonly status: number;
  readonly body: T;
  readonly headers: Headers;
}

export interface RetryOptions {
  /** Private encrypted evidence only; never log provider bodies. Failure denies continuation. */
  readonly captureResponse?: (response: { status: number; body: string; requestId: string | null }) => Promise<void>;
  readonly retries?: number;
  readonly baseDelayMs?: number;
  readonly fetchImpl?: typeof fetch;
}

function classify(status: number): ProviderErrorCode {
  if (status === 401 || status === 403) return 'AUTH';
  if (status === 429) return 'RATE_LIMIT';
  if (status >= 500) return 'SERVER';
  if (status >= 400) return 'INVALID_INPUT';
  return 'UNKNOWN';
}

function retryAfterMs(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function buildInit(request: ProviderRequest, defaultTimeoutMs: number): RequestInit {
  const init: RequestInit = {
    method: request.method,
    signal: AbortSignal.timeout(request.timeoutMs ?? defaultTimeoutMs),
    ...(request.redirect !== undefined ? { redirect: request.redirect } : {}),
  };
  if (request.headers !== undefined) init.headers = { ...request.headers };
  if (request.body !== undefined) {
    init.body = typeof request.body === 'string' ? request.body : new Uint8Array(request.body);
  }
  return init;
}

export async function requestRaw(
  request: ProviderRequest,
  options: RetryOptions = {},
): Promise<ProviderResponse<string>> {
  const retries = options.retries ?? 3;
  const baseDelay = options.baseDelayMs ?? 100;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  let lastError: ProviderHttpError | null = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) {
      const delay = lastError?.retryAfterMs ?? baseDelay * 2 ** (attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, Math.min(delay, 30_000)));
    }
    await request.authorizeAttempt?.();
    try {
      const response = await fetchImpl(request.url, buildInit(request, 20_000));
      const body = await response.text();
      if (options.captureResponse) {
        try {
          const id = response.headers.get('x-goog-request-id') ?? response.headers.get('x-request-id');
          await options.captureResponse({ status: response.status, body, requestId: id && /^[a-zA-Z0-9._:/=-]{1,200}$/.test(id) ? id : null });
        } catch {
          throw new ProviderHttpError('UNKNOWN', 'PROVIDER_EVIDENCE_FAILED', response.status, null);
        }
      }
      if (!response.ok) {
        const error = new ProviderHttpError(
          classify(response.status), 'PROVIDER_ERROR', response.status,
          retryAfterMs(response.headers.get('retry-after')),
        );
        lastError = error;
        if ((error.code === 'RATE_LIMIT' || (!request.retryOnlyRateLimit && error.code === 'SERVER')) && attempt < retries) continue;
        throw error;
      }
      return { status: response.status, body, headers: response.headers };
    } catch (error) {
      if (error instanceof ProviderHttpError) throw error;
      const name = (error as Error).name;
      lastError = new ProviderHttpError(
        name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK', 'PROVIDER_UNAVAILABLE', null, null,
      );
      if (!request.retryOnlyRateLimit && attempt < retries) continue;
      throw lastError;
    }
  }
  throw lastError ?? new ProviderHttpError('UNKNOWN', 'RETRY_EXHAUSTED', null, null);
}

async function untilAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new ProviderHttpError('TIMEOUT', 'MEDIA_DOWNLOAD_TIMEOUT', null, null);
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new ProviderHttpError('TIMEOUT', 'MEDIA_DOWNLOAD_TIMEOUT', null, null));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([operation, aborted]); }
  finally { signal.removeEventListener('abort', onAbort); }
}

export interface BytesResponse {
  readonly bytes: Buffer;
  readonly contentType: string | null;
}

export async function requestBytesWithMeta(
  request: ProviderRequest,
  options: RetryOptions & { readonly allowedRedirectHosts?: readonly string[]; readonly maxBytes?: number } = {},
): Promise<BytesResponse> {
  const retries = options.retries ?? 3;
  const baseDelay = options.baseDelayMs ?? 100;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  let lastError: ProviderHttpError | null = null;
  const signal = AbortSignal.timeout(request.timeoutMs ?? 30_000);
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) {
      const delay = lastError?.retryAfterMs ?? baseDelay * 2 ** (attempt - 1);
      await untilAbort(new Promise((resolve) => setTimeout(resolve, Math.min(delay, 30_000))), signal);
    }
    try {
      let currentUrl = request.url;

      let redirects = 0;
      let response: Response;
      while (true) {
        response = await untilAbort(fetchImpl(currentUrl, { ...buildInit({
          ...request,
          url: currentUrl,
          redirect: options.allowedRedirectHosts !== undefined ? 'manual' : (request.redirect ?? 'error'),
        }, 30_000), signal }), signal);
        if (options.allowedRedirectHosts !== undefined
            && response.status >= 300 && response.status < 400) {
          void response.body?.cancel().catch(() => {});
          const location = response.headers.get('location');
          if (location === null || redirects >= 3) {
            throw new ProviderHttpError('INVALID_INPUT', 'REDIRECT_BLOCKED', response.status, null);
          }
          const next = new URL(location, currentUrl);
          const previous = new URL(currentUrl);
          const authenticated = Object.keys(request.headers ?? {}).some((key) => ['authorization', 'x-api-key', 'cookie'].includes(key.toLowerCase()));
          if (!['http:', 'https:'].includes(next.protocol) || next.username || next.password
              || (previous.protocol === 'https:' && next.protocol !== 'https:')
              || (authenticated && next.origin !== previous.origin)
              || !options.allowedRedirectHosts.includes(next.hostname)) {
            throw new ProviderHttpError('INVALID_INPUT', 'MEDIA_HOST_NOT_ALLOWED', response.status, null);
          }
          currentUrl = next.toString();
          redirects += 1;
          continue;
        }
        break;
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        const error = new ProviderHttpError(
          classify(response.status), 'PROVIDER_ERROR', response.status,
          retryAfterMs(response.headers.get('retry-after')),
        );
        lastError = error;
        if ((error.code === 'RATE_LIMIT' || error.code === 'SERVER') && attempt < retries) continue;
        throw error;
      }
      const rawContentType = response.headers.get('content-type');
      const contentType = rawContentType ? rawContentType.split(';')[0]!.trim().toLowerCase() : null;
      const maxBytes = options.maxBytes ?? 15 * 1024 * 1024;
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('INVALID_DOWNLOAD_LIMIT');
      const advertised = response.headers.get('content-length');
      if (advertised !== null && /^\d+$/.test(advertised) && Number(advertised) > maxBytes) {
        void response.body?.cancel().catch(() => {});
        throw new ProviderHttpError('INVALID_INPUT', 'MEDIA_DOWNLOAD_OVERSIZE', response.status, null);
      }
      const reader = response.body?.getReader();
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        while (reader !== undefined) {
          const { done, value } = await untilAbort(reader.read(), signal);
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) throw new ProviderHttpError('INVALID_INPUT', 'MEDIA_DOWNLOAD_OVERSIZE', response.status, null);
          chunks.push(Buffer.from(value));
        }
        return { bytes: Buffer.concat(chunks, size), contentType };
      } finally {
        void reader?.cancel().catch(() => {});
        reader?.releaseLock();
      }
    } catch (error) {
      if (error instanceof ProviderHttpError) throw error;
      lastError = new ProviderHttpError(
        (error as Error).name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK',
        'PROVIDER_UNAVAILABLE', null, null,
      );
      if (signal.aborted || lastError.code === 'TIMEOUT') throw new ProviderHttpError('TIMEOUT', 'MEDIA_DOWNLOAD_TIMEOUT', null, null);
      if (attempt < retries) continue;
      throw lastError;
    }
  }
  throw lastError ?? new ProviderHttpError('UNKNOWN', 'RETRY_EXHAUSTED', null, null);
}

export async function requestBytes(
  request: ProviderRequest,
  options: RetryOptions & { readonly allowedRedirectHosts?: readonly string[]; readonly maxBytes?: number } = {},
): Promise<Buffer> {
  const result = await requestBytesWithMeta(request, options);
  return result.bytes;
}

// Errors never include response bodies or tokens: callers redact before logging.
export async function requestJson<T>(request: ProviderRequest, options: RetryOptions = {}): Promise<ProviderResponse<T>> {
  const raw = await requestRaw(request, options);
  let body: T;
  try {
    body = JSON.parse(raw.body) as T;
  } catch {
    throw new ProviderHttpError('UNKNOWN', 'INVALID_JSON_RESPONSE', raw.status, null);
  }
  return { status: raw.status, body, headers: raw.headers };
}
