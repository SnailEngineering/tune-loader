/**
 * Scrub secrets from anything that goes to the log file (PLAN Q23, §6 diagnostics export).
 * Jellyfin tokens appear in Authorization headers and, from legacy code, as api_key params.
 */
const PATTERNS: [RegExp, string][] = [
  [/(Token=")[^"]*(")/gi, '$1[redacted]$2'],
  [/([?&](?:api_key|ApiKey|token|pin)=)[^&\s"']+/gi, '$1[redacted]'],
  [
    /("(?:AccessToken|accessToken|refreshToken|token|Pw|password|pin)"\s*:\s*")[^"]*(")/g,
    '$1[redacted]$2',
  ],
  [/(X-Emby-Token:\s*)\S+/gi, '$1[redacted]'],
  [/(X-Plex-Token["']?\s*[:=]\s*["']?)[^&\s"',}]+/gi, '$1[redacted]'],
  [/("(?:authToken|authenticationToken)"\s*:\s*")[^"]*(")/g, '$1[redacted]$2'],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]+/g, '$1[redacted]'],
];

export function redact(text: string): string {
  return PATTERNS.reduce((acc, [re, replacement]) => acc.replace(re, replacement), text);
}

export function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return redact(value);
  if (value instanceof Error) {
    const copy = new Error(redact(value.message));
    copy.name = value.name;
    copy.stack = value.stack ? redact(value.stack) : undefined;
    return copy;
  }
  if (value && typeof value === 'object') {
    try {
      return JSON.parse(redact(JSON.stringify(value)));
    } catch {
      return '[unserializable]';
    }
  }
  return value;
}
