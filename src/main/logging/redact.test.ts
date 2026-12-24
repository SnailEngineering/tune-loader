import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { JellyfinServer } from '../jellyfin/client';
import { redact, redactValue } from './redact';

const TOKEN = 'tok-0123456789abcdef';
/** Quotes and a backslash, which are escaped once more at every level. */
const PASSWORD = 'se"cret\\pa"ss';

/** The errors a refused sign-in and a refused request really leave behind. */
async function jellyfinErrors(): Promise<Error[]> {
  const server = new JellyfinServer({
    serverUrl: 'https://music.home',
    fetch: async () => new Response('{}', { status: 401 }),
    deviceId: 'tl-test-device',
    deviceName: 'test',
    appVersion: '0.0.1',
  });
  const cause = (err: unknown) => (err as Error).cause as Error;
  return [
    await server.signInWithPassword('kid', PASSWORD).then(() => null as never, cause),
    await server
      .forUser('s', { userId: 'u', accessToken: TOKEN })
      .policy()
      .then(() => null as never, cause),
  ];
}

const clean = (text: string) => {
  expect(text).not.toContain(TOKEN);
  // Any piece of the password, however its quotes are escaped.
  expect(text).not.toMatch(/cret|pa\\*"ss/);
};

describe('a Jellyfin error', () => {
  it('really does carry the password and the token', async () => {
    const [signIn, request] = await jellyfinErrors();
    expect(JSON.stringify(signIn)).toContain('cret');
    expect(JSON.stringify(request)).toContain(TOKEN);
  });

  it('is scrubbed however it is handed to the log', async () => {
    for (const err of await jellyfinErrors()) {
      const once = JSON.stringify(err);
      for (const value of [
        err,
        { err },
        [err],
        once,
        JSON.stringify(once),
        JSON.stringify({ message: JSON.stringify({ detail: once }) }),
        JSON.stringify(JSON.stringify(JSON.stringify(once))),
        inspect(err, { depth: 6 }),
      ]) {
        const out = redactValue(value);
        clean(out instanceof Error ? `${out.message}\n${out.stack}` : JSON.stringify(out));
        clean(inspect(out, { depth: 8 }));
      }
    }
  });
});

describe('quoted secrets', () => {
  const body = JSON.stringify({ Pw: PASSWORD, Username: 'kid' });

  it.each([0, 1, 2, 3, 4])('go, and the rest stays, encoded %i more times', (times) => {
    const encode = (text: string) =>
      Array.from({ length: times }).reduce<string>((t) => JSON.stringify(t), text);
    expect(redact(encode(body))).toBe(
      encode(JSON.stringify({ Pw: '[redacted]', Username: 'kid' })),
    );
  });

  it('go from a value that was cut off', () => {
    expect(redact('{\\"accessToken\\":\\"abc')).toBe('{\\"accessToken\\":\\"[redacted]');
  });

  it('go from headers and printed objects', () => {
    for (const text of [
      `{ 'X-Emby-Token': '${TOKEN}' }`,
      `{ \\"x-refresh-token\\": \\"${TOKEN}\\" }`,
      `{ accessToken: '${TOKEN}' }`,
      `Token=\\"${TOKEN}\\"`,
    ])
      expect(redact(text)).not.toContain(TOKEN);
  });
});
