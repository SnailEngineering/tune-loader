/**
 * FAT32/exFAT-safe filename sanitization (PLAN §5.2). Pure functions; paths are decided once at
 * plan time and stored in the manifest, so changing these rules is a manifest migration
 * (bump SANITIZER_VERSION), never a silent rename.
 */

export const SANITIZER_VERSION = 1;

export interface SanitizeOptions {
  asciiOnly: boolean;
  /** Max UTF-16 units per path component (default 64, hard max 255). */
  maxComponent?: number;
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
// eslint-disable-next-line no-control-regex -- control chars are exactly what we strip
const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;

/** Small transliteration table for ASCII-only mode; anything else non-ASCII is dropped. */
const TRANSLIT: Record<string, string> = {
  ä: 'ae',
  ö: 'oe',
  ü: 'ue',
  Ä: 'Ae',
  Ö: 'Oe',
  Ü: 'Ue',
  ß: 'ss',
  æ: 'ae',
  Æ: 'AE',
  ø: 'o',
  Ø: 'O',
  å: 'a',
  Å: 'A',
  œ: 'oe',
  Œ: 'OE',
  ð: 'd',
  Ð: 'D',
  þ: 'th',
  Þ: 'Th',
  ł: 'l',
  Ł: 'L',
  đ: 'd',
  Đ: 'D',
  '‘': "'",
  '’': "'",
  '‚': "'",
  '“': '"',
  '”': '"',
  '„': '"',
  '–': '-',
  '—': '-',
  '…': '...',
  '«': '"',
  '»': '"',
  '×': 'x',
  '•': '-',
  '·': '-',
  '€': 'EUR',
  '£': 'GBP',
  '™': '',
  '©': '',
  '®': '',
};

function toAscii(s: string): string {
  let out = '';
  for (const ch of s) {
    if (ch.charCodeAt(0) < 0x80) {
      out += ch;
      continue;
    }
    if (TRANSLIT[ch] !== undefined) {
      out += TRANSLIT[ch];
      continue;
    }
    // Strip accents: é → e + combining mark → e.
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    out += [...base].filter((c) => c.charCodeAt(0) < 0x80).join('');
  }
  return out;
}

/** Truncate to `max` UTF-16 units without splitting a surrogate pair. */
export function truncateUnits(s: string, max: number): string {
  if (s.length <= max) return s;
  let cut = s.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

function trimEdges(s: string): string {
  return s.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '');
}

/** Sanitize one path component (no extension handling). */
export function sanitizeComponent(input: string, opts: SanitizeOptions): string {
  const max = Math.min(opts.maxComponent ?? 64, 255);
  let s = (input ?? '').normalize('NFC');
  if (opts.asciiOnly) s = toAscii(s);
  s = s.replace(/\s+/g, ' ').replace(ILLEGAL, '_');
  s = trimEdges(s);
  s = trimEdges(truncateUnits(s, max));
  if (RESERVED.test(s) || RESERVED.test(s.split('.')[0] ?? '')) s = `${s}_`;
  return s || 'Unknown';
}

/** Sanitize a filename, keeping (and sanitizing) its extension. */
export function sanitizeFilename(base: string, ext: string, opts: SanitizeOptions): string {
  const cleanExt = ext.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  const max = Math.min(opts.maxComponent ?? 64, 255) - (cleanExt ? cleanExt.length + 1 : 0);
  const stem = sanitizeComponent(base, { ...opts, maxComponent: Math.max(max, 8) });
  return cleanExt ? `${stem}.${cleanExt}` : stem;
}

/**
 * Pick a name that doesn't collide case-insensitively with `taken` (FAT is case-insensitive):
 * `Song.mp3`, `Song (2).mp3`, `Song (3).mp3`, ... Adds the chosen name to `taken`. The stem gives
 * way when the number would make the name longer than `max`.
 */
export function dedupe(name: string, taken: Set<string>, max = Infinity): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
    const tag = ` (${n})`;
    const room = Math.max(max - tag.length - ext.length, 1);
    candidate = `${trimEdges(truncateUnits(stem, room))}${tag}${ext}`;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

export const MAX_RELATIVE_PATH = 180;

/** Cut `over` units off a stem, ending it `~N` to show it was cut. */
function shorten(stem: string, over: number, n: number): string {
  const tag = `~${n}`;
  const keep = Math.max(stem.length - over - tag.length, 4);
  return `${trimEdges(truncateUnits(stem, keep))}${tag}`;
}

/**
 * Fit an album folder (root first, components already sanitized) into `max` by shortening the
 * album (last), then the artist (the one above), never the root.
 */
export function fitFolder(parts: string[], max: number, n = 1): string[] {
  const out = [...parts];
  for (const i of [out.length - 1, out.length - 2]) {
    const over = out.join('/').length - max;
    if (over <= 0) break;
    if (i >= 1) out[i] = shorten(out[i]!, over, n);
  }
  return out;
}

/** Fit a filename into `max`, keeping its extension. */
export function fitName(name: string, max: number): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return `${shorten(stem, name.length - max, 1)}${dot > 0 ? name.slice(dot) : ''}`;
}
