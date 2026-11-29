import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

describe('API listen address', () => {
  it('preserves the existing container bind default', () => {
    expect(loadConfig({ DATABASE_URL: 'postgresql://localhost/example' }).API_BIND_HOST).toBe('0.0.0.0');
  });
  it('supports explicit loopback for the host-network private pilot', () => {
    expect(loadConfig({ DATABASE_URL: 'postgresql://localhost/example', API_BIND_HOST: '127.0.0.1' }).API_BIND_HOST).toBe('127.0.0.1');
  });
  it('rejects blank addresses rather than letting the server pick its bind', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgresql://localhost/example', API_BIND_HOST: '' })).toThrow();
  });
});
