import { AxiosError, AxiosHeaders } from 'axios';
import { describe, expect, it } from 'vitest';
import { toNetError } from './errors';

function axiosWithStatus(status: number) {
  const headers = new AxiosHeaders();
  return new AxiosError('x', 'ERR', { headers }, null, {
    status,
    statusText: '',
    headers: {},
    config: { headers },
    data: null,
  });
}

describe('toNetError', () => {
  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not-found'],
    [500, 'server-error'],
    [418, 'bad-response'],
  ])('maps HTTP %i to %s', (status, code) => {
    expect(toNetError(axiosWithStatus(status)).code).toBe(code);
  });

  it('maps Node TLS failures', () => {
    const err = new TypeError('fetch failed', {
      cause: Object.assign(new Error('self-signed certificate in certificate chain'), {
        code: 'SELF_SIGNED_CERT_IN_CHAIN',
      }),
    });
    expect(toNetError(err).code).toBe('tls-untrusted');
  });

  it('maps Chromium net errors', () => {
    expect(toNetError(new Error('net::ERR_CERT_AUTHORITY_INVALID')).code).toBe('tls-untrusted');
    expect(toNetError(new Error('net::ERR_CONNECTION_REFUSED')).code).toBe('unreachable');
    expect(toNetError(new Error('net::ERR_TIMED_OUT')).code).toBe('timeout');
    expect(toNetError(new Error('net::ERR_UNSAFE_PORT')).code).toBe('unreachable');
  });

  it('maps Node connection refused', () => {
    const err = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
    });
    expect(toNetError(err).code).toBe('unreachable');
  });
});
