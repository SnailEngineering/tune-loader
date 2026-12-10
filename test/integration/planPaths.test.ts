import { expect, it } from 'vitest';
import { selectionKey } from '../../src/shared/schemas/manifest';
import { JellyfinServer } from '../../src/main/jellyfin/client';
import { plan } from '../../src/main/sync/planner';
import { PRESETS } from '../../src/main/sync/presets';
import { devServer } from './devServer';

/** PLAN Phase 3 "Path planner": card paths for the whole fixture library stay stable. */

const creds = await devServer();

async function library() {
  const c = creds!;
  const s = new JellyfinServer({
    serverUrl: c.server,
    fetch,
    deviceId: 'tune-loader-paths-test',
    deviceName: 'int-test',
    appVersion: '0.0.1',
  });
  const info = await s.publicInfo();
  const kid = c.kids[1]!;
  const source = s.forUser(info.id, await s.signInWithPassword(kid.name, kid.password));
  const albums = (await source.listAlbums()).sort((a, b) => a.name.localeCompare(b.name));
  return Promise.all(
    albums.map(async (a) => ({
      key: selectionKey({ source: 'jellyfin', serverId: info.id, type: 'MusicAlbum', id: a.id }),
      tracks: await source.albumTracks(a.id),
    })),
  );
}

const paths = (desired: Awaited<ReturnType<typeof library>>, preset: string, asciiOnly = false) =>
  plan({
    desired,
    manifestFiles: [],
    card: new Map(),
    preset: PRESETS[preset]!,
    asciiOnly,
    musicRoot: 'Music',
    bitrate: 320_000,
    cluster: 32768,
  })
    .adds.map((a) => a.path)
    .sort();

it.skipIf(!creds)('card paths for the fixture library (Y2, very basic, ASCII)', async () => {
  const desired = await library();
  expect(paths(desired, 'innioasis-y2')).toMatchSnapshot('innioasis-y2');
  expect(paths(desired, 'very-basic')).toMatchSnapshot('very-basic (flat)');
  expect(paths(desired, 'generic', true)).toMatchSnapshot('generic, ASCII only');
});
