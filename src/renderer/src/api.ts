import type { AppError, ErrorCode, Result } from '@shared/ipc';

export const api = window.api;

/** Grown-up-facing explanations for setup screens. */
const PARENT_TEXT: Record<ErrorCode, string> = {
  unreachable:
    "Can't reach that server. Check the address and that this computer is on the home network.",
  'tls-untrusted':
    "This computer doesn't trust the server's certificate. Add your home CA to this computer's trust store.",
  timeout: 'The server took too long to answer. Try again.',
  unauthorized: 'That username or password is not right.',
  forbidden: "This account isn't allowed to do that. Check its permissions in Jellyfin.",
  'not-found': "That address doesn't look like a Jellyfin server.",
  'server-too-old': 'This Jellyfin is too old. Please update the server to version 12 or newer.',
  'server-error': 'The server had a problem. Try again in a moment.',
  'bad-response': 'The server sent something unexpected.',
  'no-server': 'Set up the server first.',
  'no-profile': 'Pick a kid first.',
  'invalid-input': 'Please check what you typed.',
  'card-busy': 'The card is still busy. Wait a moment and try again.',
  'card-full': "That won't fit on the card.",
  'parent-locked': 'Enter the grown-ups PIN first.',
  internal: 'Something went wrong. Details are in the log.',
};

/** Kid-facing text: short, no jargon (PLAN §4.1, Q11). */
const KID_TEXT: Partial<Record<ErrorCode, string>> = {
  unreachable: "Can't reach the music computer right now.",
  timeout: 'The music computer is slow. Try again!',
  unauthorized: 'Ask a grown-up to sign you in again.',
  'card-busy': 'Wait a sec… try again!',
  'card-full': "That won't fit on your card! Take something off first.",
};

export function parentMessage(e: AppError): string {
  return PARENT_TEXT[e.code] ?? PARENT_TEXT.internal;
}

export function kidMessage(e: AppError): string {
  return KID_TEXT[e.code] ?? 'Oops! Something went wrong. Ask a grown-up.';
}

export async function unwrap<T>(p: Promise<Result<T>>): Promise<T> {
  const r = await p;
  if (r.ok) return r.value;
  throw r.error;
}

export function isAppError(e: unknown): e is AppError {
  return !!e && typeof e === 'object' && 'code' in e && 'message' in e;
}

export const AVATARS: Record<string, string> = {
  fox: '🦊',
  cat: '🐱',
  owl: '🦉',
  frog: '🐸',
  panda: '🐼',
  unicorn: '🦄',
  robot: '🤖',
  rocket: '🚀',
};

export const COLORS = ['#FF7A00', '#E0245E', '#7B3FE4', '#1D9BF0', '#00A86B', '#F5B800'];

export function formatDuration(ms: number | undefined): string {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}
