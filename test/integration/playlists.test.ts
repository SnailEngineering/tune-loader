import { beforeAll, describe, expect, it } from 'vitest';
import { JellyfinServer, type JellyfinSource } from '../../src/main/jellyfin/client';
import { NetError } from '../../src/main/net/errors';
import { devServer } from './devServer';

/** PLAN Phase 4 "Playlist service": every edit against the real 12.4 server, as a kid. */

const creds = await devServer();
const suite = creds ? describe : describe.skip;

suite('playlist editing as a kid (integration)', () => {
  let kid: JellyfinSource;
  let other: JellyfinSource;
  let tracks: string[];

  beforeAll(async () => {
    const c = creds!;
    const s = new JellyfinServer({
      serverUrl: c.server,
      fetch,
      deviceId: 'tune-loader-playlist-test',
      deviceName: 'int-test',
      appVersion: '0.0.1',
    });
    const info = await s.publicInfo();
    kid = s.forUser(info.id, await s.signInWithPassword(c.kids[1]!.name, c.kids[1]!.password));
    other = s.forUser(info.id, await s.signInWithPassword(c.kids[0]!.name, c.kids[0]!.password));
    const album = (await kid.listAlbums()).find((a) => a.name === 'Happy Songs')!;
    tracks = (await kid.albumTracks(album.id)).map((t) => t.id);
  });

  it('create, add, refuse duplicates, move, remove, rename, delete', async () => {
    const id = await kid.createPlaylist('Test Mix', [tracks[0]!, tracks[1]!]);
    try {
      expect((await kid.listPlaylists()).map((p) => p.name)).toContain('Test Mix');

      // tracks[0] is already there: skipped, not duplicated.
      expect(await kid.addToPlaylist(id, [tracks[2]!, tracks[0]!, tracks[2]!])).toEqual([
        tracks[2],
      ]);
      let entries = await kid.playlistEntries(id);
      expect(entries.map((e) => e.track.id)).toEqual([tracks[0], tracks[1], tracks[2]]);
      // 12.4: entry ids equal track ids (PLAN), so one song can only be in a playlist once.
      expect(entries.map((e) => e.entryId)).toEqual(entries.map((e) => e.track.id));

      await kid.movePlaylistEntry(id, entries[2]!.entryId, 0);
      entries = await kid.playlistEntries(id);
      expect(entries.map((e) => e.track.id)).toEqual([tracks[2], tracks[0], tracks[1]]);

      await kid.removeFromPlaylist(id, [entries[1]!.entryId]);
      entries = await kid.playlistEntries(id);
      expect(entries.map((e) => e.track.id)).toEqual([tracks[2], tracks[1]]);

      await kid.renamePlaylist(id, 'Best Mix');
      expect((await kid.listPlaylists()).find((p) => p.id === id)?.name).toBe('Best Mix');

      // Private: the other kid can't see it.
      expect((await other.listPlaylists()).some((p) => p.id === id)).toBe(false);
    } finally {
      await kid.deletePlaylist(id);
    }
    expect((await kid.listPlaylists()).some((p) => p.id === id)).toBe(false);
  });

  it("a kid can't change another kid's playlist", async () => {
    const id = await other.createPlaylist('Not Yours', [tracks[0]!]);
    try {
      await expect(kid.renamePlaylist(id, 'Mine now')).rejects.toBeInstanceOf(NetError);
      await expect(kid.deletePlaylist(id)).rejects.toBeInstanceOf(NetError);
    } finally {
      await other.deletePlaylist(id);
    }
  });
});
