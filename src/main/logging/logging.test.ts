import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { redact, redactValue } from './redact';
import { rotateLogs } from './rotate';

describe('redact', () => {
  it.each([
    ['MediaBrowser Client="x", Token="abc123"', 'MediaBrowser Client="x", Token="[redacted]"'],
    [
      'GET /Audio/1/stream?api_key=secret&static=true',
      'GET /Audio/1/stream?api_key=[redacted]&static=true',
    ],
    ['{"AccessToken":"tok","User":{}}', '{"AccessToken":"[redacted]","User":{}}'],
    ['{"Username":"kid","Pw":"hunter2"}', '{"Username":"kid","Pw":"[redacted]"}'],
    ['Authorization: Bearer eyJhbGciOi.abc', 'Authorization: Bearer [redacted]'],
    ['/home/users/u/switch?pin=1234', '/home/users/u/switch?pin=[redacted]'],
  ])('scrubs %s', (input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it('leaves ordinary text alone', () => {
    expect(redact('Synced 12 songs to Music/Artist/Album')).toBe(
      'Synced 12 songs to Music/Artist/Album',
    );
  });

  it('scrubs objects and errors', () => {
    expect(redactValue({ token: 'x', n: 1 })).toEqual({ token: '[redacted]', n: 1 });
    expect((redactValue(new Error('bad Token="zzz"')) as Error).message).toBe(
      'bad Token="[redacted]"',
    );
  });
});

describe('rotateLogs', () => {
  it('keeps at most N files and shifts them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'logs-'));
    const log = join(dir, 'main.log');
    try {
      for (let i = 1; i <= 7; i++) {
        writeFileSync(log, `gen ${i}`);
        rotateLogs(log, 5);
      }
      expect(existsSync(log)).toBe(false);
      expect(readFileSync(join(dir, 'main.1.log'), 'utf8')).toBe('gen 7');
      expect(readFileSync(join(dir, 'main.4.log'), 'utf8')).toBe('gen 4');
      expect(existsSync(join(dir, 'main.5.log'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
