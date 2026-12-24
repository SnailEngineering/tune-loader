/**
 * Scrub secrets from anything that goes to the log file (PLAN Q23, §6 diagnostics export).
 * Jellyfin tokens appear in Authorization headers and, from legacy code, as api_key params.
 * The log can be opened and passed on, so this doesn't count on nobody logging a whole error.
 */

/** Names whose values are secrets, in JSON, in headers and in printed objects. */
const SECRET =
  'accessToken|refreshToken|authToken|authenticationToken|token|Pw|password|pin|' +
  'X-Emby-Token|X-Plex-Token|X-Refresh-Token';
const SECRET_NAME = new RegExp(`^(?:${SECRET})$`, 'i');

/**
 * Where a quoted secret starts: `"Pw":"` or `Token="`. A quote inside JSON inside JSON has
 * backslashes before it, and the same number again marks the end of the value.
 */
const OPENINGS = [new RegExp(`(\\\\*")(?:${SECRET})\\1\\s*:\\s*\\1`, 'gi'), /Token=(\\*")/gi];

const PATTERNS: [RegExp, string][] = [
  [/([?&](?:api_key|ApiKey|token|pin)=)[^&\s"']+/gi, '$1[redacted]'],
  // As printed by `util.inspect`: single quotes, names with or without them.
  [new RegExp(`(\\b(?:${SECRET})'?\\s*:\\s*')(?:\\\\.|[^'\\\\])*`, 'gi'), '$1[redacted]'],
  [/(X-Emby-Token:\s*)[^\s"'\\]+/gi, '$1[redacted]'],
  [/(X-Plex-Token["']?\s*[:=]\s*["']?)[^&\s"',}\\]+/gi, '$1[redacted]'],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]+/g, '$1[redacted]'],
];

/** What can come after the quote that closes a value. */
const AFTER_VALUE = /\s*(?:$|[,}\]'"]|\\+[nrt])/y;

/**
 * The end of a value whose quotes have `depth` backslashes: the first quote escaped just like
 * that, with something after it that can follow a value. A quote that is part of the value has
 * more backslashes; printed by `util.inspect` it may not, but then the value carries on.
 */
function endOfValue(text: string, from: number, depth: number): number {
  let backslashes = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') backslashes++;
    else {
      if (text[i] === '"' && backslashes % (2 * depth + 2) === depth) {
        AFTER_VALUE.lastIndex = i + 1;
        if (AFTER_VALUE.test(text)) return i - depth;
      }
      backslashes = 0;
    }
  }
  return text.length;
}

function redactQuoted(text: string, opening: RegExp): string {
  let out = '';
  let done = 0;
  for (const found of text.matchAll(opening)) {
    const from = found.index + found[0].length;
    // Inside a value already taken out.
    if (from < done) continue;
    out += `${text.slice(done, from)}[redacted]`;
    done = endOfValue(text, from, found[1]!.length - 1);
  }
  return out + text.slice(done);
}

export function redact(text: string): string {
  const quoted = OPENINGS.reduce(redactQuoted, text);
  return PATTERNS.reduce((acc, [re, replacement]) => acc.replace(re, replacement), quoted);
}

export function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return redact(value);
  if (value instanceof Error) {
    // Only these two: an HTTP error also carries the request, password and token included.
    const copy = new Error(redact(value.message));
    copy.name = value.name;
    copy.stack = value.stack ? redact(value.stack) : undefined;
    return copy;
  }
  if (value && typeof value === 'object') {
    try {
      return JSON.parse(
        JSON.stringify(value, (name, v: unknown) => {
          if (v != null && SECRET_NAME.test(name)) return '[redacted]';
          return typeof v === 'string' ? redact(v) : v;
        }),
      );
    } catch {
      return '[unserializable]';
    }
  }
  return value;
}
