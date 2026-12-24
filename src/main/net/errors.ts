import { isAxiosError } from 'axios';

/**
 * Every network failure is mapped to one of these codes; the UI maps codes to friendly text
 * (PLAN §4.1 "never show raw errors").
 */
export type NetErrorCode =
  | 'unreachable'
  | 'not-https'
  | 'tls-untrusted'
  | 'timeout'
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'server-too-old'
  | 'server-error'
  | 'bad-response'
  | 'read-only'
  | 'convert-failed'
  | 'no-converter'
  | 'folder-missing'
  | 'folder-is-card'
  | 'network-address'
  | 'invalid-input';

export class NetError extends Error {
  constructor(
    readonly code: NetErrorCode,
    message: string,
    readonly status?: number,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'NetError';
  }
}

/** What an https request to a plain-http server fails with. Checked before the TLS patterns. */
const NOT_HTTPS_PATTERNS = [
  /ERR_SSL_PROTOCOL_ERROR/,
  /EPROTO/,
  /wrong[ _]version[ _]number/i,
  /packet[ _]length[ _]too[ _]long/i,
];
const TLS_PATTERNS = [
  /CERT_/i,
  /SELF_SIGNED/i,
  /UNABLE_TO_VERIFY/i,
  /ERR_SSL/i,
  /certificate/i,
  /ERR_TLS/i,
];
const UNREACHABLE_PATTERNS = [
  /ECONNREFUSED/,
  /ENOTFOUND/,
  /EHOSTUNREACH/,
  /ENETUNREACH/,
  /EAI_AGAIN/,
  /ERR_CONNECTION_REFUSED/,
  /ERR_NAME_NOT_RESOLVED/,
  /ERR_ADDRESS_UNREACHABLE/,
  /ERR_INTERNET_DISCONNECTED/,
  /ERR_UNSAFE_PORT/,
  /ERR_CONNECTION_RESET/,
  /ERR_EMPTY_RESPONSE/,
  /ERR_NETWORK_CHANGED/,
  /fetch failed/i,
  /Network Error/i,
];

function describeChain(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let i = 0; cur && i < 5; i++) {
    const e = cur as { message?: unknown; code?: unknown; cause?: unknown };
    if (e.code) parts.push(String(e.code));
    if (e.message) parts.push(String(e.message));
    cur = e.cause;
  }
  return parts.join(' | ');
}

export function toNetError(err: unknown): NetError {
  if (err instanceof NetError) return err;
  if (isAxiosError(err) && err.response) {
    const status = err.response.status;
    if (status === 401)
      return new NetError('unauthorized', 'Not signed in or token revoked', status, { cause: err });
    if (status === 403)
      return new NetError('forbidden', 'This account is not allowed to do that', status, {
        cause: err,
      });
    if (status === 404)
      return new NetError('not-found', 'Not found on the server', status, { cause: err });
    if (status >= 500)
      return new NetError('server-error', `Server error ${status}`, status, { cause: err });
    return new NetError('bad-response', `Unexpected status ${status}`, status, { cause: err });
  }
  const chain = describeChain(err);
  if (/timeout|ETIMEDOUT|ECONNABORTED|ERR_TIMED_OUT/i.test(chain)) {
    return new NetError('timeout', 'The server took too long to answer', undefined, { cause: err });
  }
  if (NOT_HTTPS_PATTERNS.some((p) => p.test(chain))) {
    return new NetError('not-https', "The server didn't answer with https", undefined, {
      cause: err,
    });
  }
  if (TLS_PATTERNS.some((p) => p.test(chain))) {
    return new NetError('tls-untrusted', "Can't verify this server's certificate", undefined, {
      cause: err,
    });
  }
  if (UNREACHABLE_PATTERNS.some((p) => p.test(chain))) {
    return new NetError('unreachable', "Can't reach the server", undefined, { cause: err });
  }
  return new NetError('bad-response', chain || 'Unknown network error', undefined, { cause: err });
}
