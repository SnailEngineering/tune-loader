import type { ErrorCode } from '@shared/ipc';

/** Failures that a server which only speaks http can cause. */
const MAYBE_HTTP: ErrorCode[] = ['not-https', 'unreachable', 'timeout', 'tls-untrusted'];

/**
 * The same address with http://, to offer when https was only assumed (no scheme was typed) and
 * didn't work. It is never tried without the grown-up asking: http isn't encrypted.
 */
export function httpInstead(address: string, failure: ErrorCode | null): string | null {
  const typed = address.trim();
  if (!typed || typed.includes('://') || !failure || !MAYBE_HTTP.includes(failure)) return null;
  return `http://${typed}`;
}
