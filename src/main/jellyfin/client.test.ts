import { describe, expect, it } from 'vitest';
import { JellyfinServer } from './client';

const answering = (body: string, type: string) =>
  new JellyfinServer({
    serverUrl: 'https://music.home',
    fetch: async () => new Response(body, { headers: { 'content-type': type } }),
    deviceId: 'tl-test-device',
    deviceName: 'test',
    appVersion: '0.0.1',
  });

describe('publicInfo', () => {
  it.each([
    ['a web page', '<!doctype html><title>Audiobookshelf</title>', 'text/html'],
    ['other JSON', '{"app":"audiobookshelf"}', 'application/json'],
  ])('says %s is not a Jellyfin server', async (_name, body, type) => {
    await expect(answering(body, type).publicInfo()).rejects.toMatchObject({ code: 'not-found' });
  });
});
