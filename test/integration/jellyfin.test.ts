import { beforeAll, describe, expect, it } from 'vitest';
import { JellyfinServer, type JellyfinSource } from '../../src/main/jellyfin/client';
import { NetError } from '../../src/main/net/errors';
import { devServer, type DevCredentials } from './devServer';

const creds = await devServer();
const suite = creds ? describe : describe.skip;

function server(c: DevCredentials, url = c.server) {
  return new JellyfinServer({
    serverUrl: url,
    fetch,
    deviceId: 'tune-loader-int-test',
    deviceName: 'int-test',
    appVersion: '0.0.1',
  });
}

suite('Jellyfin 12.4 dev server (integration)', () => {
  const c = creds!;
  let kidA: JellyfinSource;
  let kidB: JellyfinSource;

  beforeAll(async () => {
    const s = server(c);
    const info = await s.publicInfo();
    const [a, b] = c.kids;
    kidA = s.forUser(info.id, await s.signInWithPassword(a!.name, a!.password));
    kidB = s.forUser(info.id, await s.signInWithPassword(b!.name, b!.password));
  });

  it('reads public info and passes the 12.0 gate', async () => {
    const info = await server(c).publicInfo();
    expect(info.id).toBe(c.serverId);
    expect(info.version).toMatch(/^12\./);
  });

  it('rejects a bad password with an unauthorized error', async () => {
    await expect(server(c).signInWithPassword('kid-a', 'wrong')).rejects.toMatchObject({
      code: 'unauthorized',
    });
  });

  it('maps a dead server to unreachable', async () => {
    await expect(server(c, 'http://127.0.0.1:9').publicInfo()).rejects.toBeInstanceOf(NetError);
    await expect(server(c, 'http://127.0.0.1:9').publicInfo()).rejects.toMatchObject({
      code: 'unreachable',
    });
  });

  it('kid accounts can download and transcode, and are not admins', async () => {
    expect(await kidA.policy()).toEqual({
      isAdministrator: false,
      canDownload: true,
      canTranscodeAudio: true,
    });
  });

  it('each kid only sees their own libraries (PLAN Q2/Q10)', async () => {
    const a = await kidA.listAlbums();
    const b = await kidB.listAlbums();
    expect(a.map((x) => x.name)).not.toContain('Late Night');
    expect(b.map((x) => x.name)).toContain('Late Night');
    expect(a.length).toBeLessThan(b.length);
    expect((await kidA.musicLibraryIds()).length).toBe(1);
    expect((await kidB.musicLibraryIds()).length).toBe(2);
  });

  it('albums carry MusicBrainz IDs from Picard-style tags (PLAN Q4)', async () => {
    const lion = (await kidA.listAlbums()).find((x) => x.name === 'The Lion Story');
    expect(lion?.musicBrainz?.album).toMatch(/^[0-9a-f-]{36}$/);
    expect(lion?.year).toBe(1994);
  });

  it('album tracks come in disc/track order with file facts', async () => {
    const album = (await kidA.listAlbums()).find((x) => x.name.startsWith('Double Trouble'))!;
    const tracks = await kidA.albumTracks(album.id);
    expect(tracks.map((t) => [t.discNumber, t.trackNumber])).toEqual([
      [1, 1],
      [1, 2],
      [2, 1],
      [2, 2],
    ]);
    expect(tracks[0]!.file.container).toBe('flac');
    expect(tracks[0]!.file.sizeBytes).toBeGreaterThan(0);
    expect(tracks[0]!.durationMs).toBeGreaterThan(5000);
  });

  it('lists artists', async () => {
    const names = (await kidA.listArtists()).map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['Lion Pride', 'Sunny Band']));
    expect(names).not.toContain('Grown Up Band');
  });

  it('search finds "lion" album and artist', async () => {
    const r = await kidA.search('lion');
    expect(r.albums.map((a) => a.name)).toContain('The Lion Story');
    expect(r.artists.map((a) => a.name)).toContain('Lion Pride');
  });

  it('search respects account restrictions', async () => {
    const r = await kidA.search('espresso');
    expect(r.tracks).toHaveLength(0);
  });

  it('lists kid-b playlist entries with entry IDs', async () => {
    const lists = await kidB.listPlaylists();
    const car = lists.find((p) => p.name === 'Car Songs');
    expect(car).toBeDefined();
    const entries = await kidB.playlistEntries(car!.id);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries[0]!.entryId).toBeTruthy();
    // Jellyfin 12.4: PlaylistItemId == track Id, so entry IDs can't tell duplicates apart.
    // The app therefore never puts the same song in a playlist twice (PLAN §3.2).
    expect(entries[0]!.entryId).toBe(entries[0]!.track.id);
  });

  it('fetches cover art', async () => {
    const album = (await kidA.listAlbums()).find((x) => x.name === 'Happy Songs')!;
    const res = await kidA.fetchCover(album.id, album.imageTag, 200);
    expect(res.headers.get('content-type')).toMatch(/image\//);
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(100);
  });

  it('Quick Connect can be started (POST /QuickConnect/Initiate)', async () => {
    const qc = await server(c).quickConnectStart();
    expect(qc.code).toMatch(/^\d{6}$/);
    expect(await server(c).quickConnectApproved(qc.secret)).toBe(false);
  });
});
