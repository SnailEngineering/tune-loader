import type { AppError, ErrorCode, Result, SourceView } from '@shared/ipc';

export const api = window.api;

/** Grown-up-facing explanations for setup screens. */
const PARENT_TEXT: Record<ErrorCode, string> = {
  unreachable:
    "Can't reach that server. Check the address and that this computer is on the home network.",
  'not-https': "That server didn't answer with https.",
  'tls-untrusted':
    "This computer doesn't trust the server's certificate. Add your home CA to this computer's trust store.",
  timeout: 'The server took too long to answer. Try again.',
  unauthorized: 'That username or password is not right.',
  forbidden: "This account isn't allowed to do that. Check its permissions on the server.",
  'not-found': "Couldn't find that.",
  'server-too-old': 'This Jellyfin is too old. Please update the server to version 12 or newer.',
  'server-error': 'The server had a problem. Try again in a moment.',
  'bad-response': 'The server sent something unexpected.',
  'no-server': 'Set up a music source first.',
  'source-in-use': 'A kid still uses this music. Remove them first.',
  'wrong-account': "That's a different account.",
  'plex-signed-out': 'Sign in to Plex again first: press Change next to your Plex server.',
  'in-the-way': 'Another file is in the way on the card.',
  'read-only': "That playlist can't be changed here.",
  'convert-failed': "A song couldn't be converted to MP3.",
  'no-converter': 'Converting songs needs ffmpeg, and it is not installed on this computer.',
  'folder-missing':
    "Can't open that folder. Check the path, and that the drive or network share is connected.",
  'folder-is-card': 'That is a music card. Pick the folder your music library is in.',
  'network-address':
    'Connect to the network drive on this computer first (Finder, Files or Explorer), then pick its folder here.',
  'no-profile': 'Pick a kid first.',
  'invalid-input': 'Please check what you typed.',
  'card-busy': 'The card is still busy. Wait a moment and try again.',
  'card-full': "That won't fit on the card.",
  'card-protected': "That drive holds your music library, so Tune Loader won't change it.",
  'parent-locked': 'Enter the grown-ups PIN first.',
  internal: 'Something went wrong. Details are in the log.',
};

/** Kid-facing text: short, no jargon (PLAN §4.1, Q11). */
const KID_TEXT: Partial<Record<ErrorCode, string>> = {
  unreachable: "Can't reach the music computer right now.",
  'not-https': "Can't reach the music computer right now.",
  timeout: 'The music computer is slow. Try again!',
  unauthorized: 'Ask a grown-up to sign you in again.',
  'read-only': "This playlist can't be changed.",
  'card-busy': 'Wait a sec… try again!',
  'card-full': "That won't fit on your card! Take something off first.",
  'card-protected': "This drive can't be used as a music card. Ask a grown-up.",
};

/** The same error means different things for different sources. */
const SOURCE_TEXT: Record<SourceView['kind'], Partial<Record<ErrorCode, string>>> = {
  jellyfin: {
    'not-found': "That address doesn't look like a Jellyfin server.",
    forbidden: "This account isn't allowed to do that. Check its permissions in Jellyfin.",
  },
  plex: {
    unreachable:
      "Can't reach the Plex server. Check that it is on, and that this computer is online.",
    unauthorized: "Plex didn't accept that. Check the PIN, or sign in to Plex again.",
    forbidden: "That person can't use this Plex server. Share its music with them in Plex.",
    'not-found': "Couldn't find that on your Plex account.",
  },
  folder: {
    unreachable: "Can't open the music folder. Is the drive or network share connected?",
    timeout: 'The drive took too long to answer. Try again.',
    forbidden: "This computer won't let Tune Loader open that folder. Check its permissions.",
    'invalid-input': 'Type the full path to the folder, or use Choose folder.',
  },
  audiobookshelf: {
    'not-found': "That address doesn't look like an Audiobookshelf server.",
    forbidden: "This account isn't allowed to do that. Check its permissions in Audiobookshelf.",
    'server-too-old': 'This Audiobookshelf is too old. Please update it.',
  },
};

export const SOURCE_NAMES: Record<SourceView['kind'], string> = {
  jellyfin: 'Jellyfin',
  plex: 'Plex',
  folder: 'Folder',
  audiobookshelf: 'Audiobookshelf',
};

export function parentMessage(e: AppError, kind?: SourceView['kind']): string {
  return (kind && SOURCE_TEXT[kind][e.code]) ?? PARENT_TEXT[e.code] ?? PARENT_TEXT.internal;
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
  pig: '🐷',
};

export const COLORS = ['#FF7A00', '#E0245E', '#7B3FE4', '#1D9BF0', '#00A86B', '#F5B800'];

export function formatDuration(ms: number | undefined): string {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}
