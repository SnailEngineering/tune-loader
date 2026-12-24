import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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

  it('tells a plain-http server apart from a certificate problem', () => {
    expect(toNetError(new Error('net::ERR_SSL_PROTOCOL_ERROR')).code).toBe('not-https');
    const eproto = Object.assign(new Error('write EPROTO'), { code: 'EPROTO' });
    expect(toNetError(new TypeError('fetch failed', { cause: eproto })).code).toBe('not-https');
    expect(toNetError(new Error('SSL routines: wrong version number')).code).toBe('not-https');
    expect(toNetError(new Error('net::ERR_SSL_VERSION_OR_CIPHER_MISMATCH')).code).toBe(
      'tls-untrusted',
    );
  });

  it('knows a real plain-http server addressed as https', async () => {
    const server = createServer((_req, res) => void res.end('hello'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      const err = await fetch(`https://127.0.0.1:${port}/`).then(
        () => null,
        (e: unknown) => e,
      );
      expect(toNetError(err).code).toBe('not-https');
    } finally {
      server.close();
    }
  });

  it('maps Node connection refused', () => {
    const err = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
    });
    expect(toNetError(err).code).toBe('unreachable');
  });
});
