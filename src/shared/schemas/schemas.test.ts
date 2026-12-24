import { describe, expect, it } from 'vitest';
import {
  CardManifest,
  migrateManifest,
  selectionKey,
  type CardManifest as Manifest,
} from './manifest';
import { Settings, defaultSettings, migrateSettings } from './settings';

const now = '2026-12-09T18:00:00Z';

function sampleManifest(): Manifest {
  const sel = {
    source: 'jellyfin' as const,
    serverId: 'srv1',
    type: 'MusicAlbum' as const,
    id: 'alb1',
  };
  return {
    schema: 2,
    app: { name: 'offline-syncer', version: '0.0.1' },
    cardId: '6f1c2b9e-0c7e-4b8a-9a52-3f0f3c1d2a11',
    owner: {
      profileId: 'p1',
      name: 'Kid A',
      avatar: 'fox',
      color: '#FF7A00',
      account: { source: 'jellyfin', serverId: 'srv1', userId: 'u1' },
    },
    servers: [{ source: 'jellyfin', id: 'srv1', name: 'Home' }],
    createdAt: now,
    updatedAt: now,
    layout: { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
    selections: [{ ...sel, name: 'Album', addedAt: now }],
    files: [
      {
        path: 'Music/Artist/Album/01 - Song.mp3',
        source: 'jellyfin',
        serverId: 'srv1',
        itemId: 't1',
        ownedBy: [selectionKey(sel)],
        size: 1234,
        origin: { container: 'flac' },
        output: { codec: 'mp3', bitrate: 320000, transcoded: true },
        writtenAt: now,
      },
    ],
    playlists: [],
    inProgress: null,
  };
}

describe('CardManifest', () => {
  it('accepts a valid manifest', () => {
    expect(CardManifest.parse(sampleManifest())).toBeTruthy();
    expect(migrateManifest(sampleManifest()).cardId).toBe(sampleManifest().cardId);
  });

  it.each([
    ['absolute path', '/etc/passwd'],
    ['parent traversal', 'Music/../../x.mp3'],
    ['backslashes', 'Music\\x.mp3'],
  ])('rejects file paths with %s', (_label, path) => {
    const m = sampleManifest();
    m.files[0]!.path = path;
    expect(CardManifest.safeParse(m).success).toBe(false);
  });

  it('rejects a file owned by nothing', () => {
    const m = sampleManifest();
    m.files[0]!.ownedBy = [];
    expect(CardManifest.safeParse(m).success).toBe(false);
  });

  it('rejects unknown schema versions', () => {
    expect(() => migrateManifest({ ...sampleManifest(), schema: 99 })).toThrow(/unsupported/);
    expect(() => migrateManifest(null)).toThrow();
  });

  it('selection keys include source and server', () => {
    expect(selectionKey({ source: 'jellyfin', serverId: 's', type: 'Playlist', id: 'p' })).toBe(
      'jellyfin:s:Playlist:p',
    );
  });
});

describe('schema 1 (Jellyfin only)', () => {
  it('card manifests keep their owner account and files', () => {
    const { account: _a, ...owner } = sampleManifest().owner;
    const old = { ...sampleManifest(), schema: 1, owner: { ...owner, jellyfinUserId: 'u1' } };
    expect(migrateManifest(old)).toEqual(sampleManifest());
  });

  it('settings turn the server into a source and link the kids to it', () => {
    const { sources: _s, ...rest } = defaultSettings();
    const kid = { id: 'p', name: 'A', avatar: 'fox', color: '#FF7A00' };
    const next = migrateSettings({
      ...rest,
      schema: 1,
      server: { url: 'https://jf.home', id: 'srv1', name: 'Home', version: '12.4.0' },
      profiles: [{ ...kid, jellyfin: { userId: 'u1', userName: 'kid-a' } }, kid],
    });
    expect(next.sources).toEqual([
      { kind: 'jellyfin', url: 'https://jf.home', id: 'srv1', name: 'Home', version: '12.4.0' },
    ]);
    expect(next.profiles[0]!.account).toEqual({
      kind: 'jellyfin',
      sourceId: 'srv1',
      userId: 'u1',
      userName: 'kid-a',
    });
    expect(next.profiles[1]).toEqual(kid);
    expect(next.deviceId).toBe(rest.deviceId);
  });
});

describe('Settings', () => {
  it('keeps where a music folder is, and reads folders from before that was kept', () => {
    const folder = { kind: 'folder' as const, id: 'f', name: 'music', path: '/music' };
    for (const source of [folder, { ...folder, onVolume: 'U' }, { ...folder, onVolume: null }]) {
      const stored = JSON.parse(JSON.stringify({ ...defaultSettings(), sources: [source] }));
      expect(Settings.parse(stored).sources).toEqual([source]);
    }
  });

  it('defaults are valid and match decisions', () => {
    const d = defaultSettings();
    expect(Settings.parse(d)).toEqual(d);
    expect(d.deviceId).toMatch(/^tl-/);
    expect(defaultSettings().deviceId).not.toBe(d.deviceId);
    expect(d.player).toEqual({ preset: 'innioasis-y2', bitrate: 320_000 });
    expect(d.permissions.removeOtherStuffNeedsPin).toBe(false);
    expect(d.preview.volumeCap).toBe(0.7);
  });

  it('rejects a non-URL server address and bad colors', () => {
    const d = defaultSettings();
    expect(
      Settings.safeParse({
        ...d,
        sources: [{ kind: 'jellyfin', url: 'nope', id: 'x', name: '', version: '12.4.0' }],
      }).success,
    ).toBe(false);
    expect(
      Settings.safeParse({
        ...d,
        profiles: [{ id: 'p', name: 'A', avatar: 'fox', color: 'orange' }],
      }).success,
    ).toBe(false);
  });
});
