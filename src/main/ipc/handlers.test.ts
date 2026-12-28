import { describe, expect, it, vi } from 'vitest';
import { IpcChannels } from '@shared/ipc';
import {
  forwardLog,
  ping,
  registerIpcHandlers,
  type HandlerDeps,
  type IpcMainLike,
} from './handlers';

function fakeIpc() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc: IpcMainLike = { handle: (channel, listener) => void handlers.set(channel, listener) };
  return {
    ipc,
    handlers,
    invoke: (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args),
  };
}

function deps(overrides: Partial<HandlerDeps['services']> = {}): HandlerDeps {
  const services = {
    state: vi.fn(() => ({ server: null, profiles: [], activeProfileId: null })),
    connectSource: vi.fn(async (input: unknown) => ({ id: 'id', kind: 'jellyfin', input })),
    addKid: vi.fn(),
    removeKid: vi.fn(async () => null),
    editKid: vi.fn(),
    signInKid: vi.fn(),
    openLog: vi.fn(),
    setTheme: vi.fn(async () => null),
    setOptions: vi.fn(async () => null),
    setActiveProfile: vi.fn(async () => null),
    library: vi.fn(),
    refreshLibrary: vi.fn(),
    albumTracks: vi.fn(),
    playlistEntries: vi.fn(),
    parentStatus: vi.fn(() => ({ pinSet: false, unlocked: true, lockedForMs: 0 })),
    unlockParent: vi.fn(async () => ({ pinSet: true, unlocked: true, lockedForMs: 0 })),
    lockParent: vi.fn(async () => null),
    setParentPin: vi.fn(async () => ({ pinSet: true, unlocked: true, lockedForMs: 0 })),
    editPlaylist: vi.fn(async () => ({ playlistId: 'p', entries: [] })),
    search: vi.fn(async () => ({ artists: [], albums: [], tracks: [] })),
    cards: vi.fn(() => []),
    selectCard: vi.fn(async () => null),
    claimCard: vi.fn(async () => null),
    restoreCard: vi.fn(async () => null),
    startCardOver: vi.fn(async () => null),
    ejectCards: vi.fn(async () => []),
    openCard: vi.fn(async () => null),
    changeCardOwner: vi.fn(async () => null),
    cardContents: vi.fn(async () => null),
    checkPicks: vi.fn(async () => null),
    setSelection: vi.fn(async () => null),
    otherStuff: vi.fn(async () => []),
    setOtherRemoval: vi.fn(async () => []),
    startSync: vi.fn(async () => null),
    cancelSync: vi.fn(async () => null),
    sawLoad: vi.fn(async () => null),
    ...overrides,
  } as unknown as HandlerDeps['services'];
  return {
    appInfo: () => ({ name: 'x', version: '1', platform: 'darwin', arch: 'arm64' }),
    log: () => {},
    updates: { status: () => null, open: async () => null },
    services,
  };
}

describe('ipc handlers', () => {
  it('registers a handler for every channel', () => {
    const { ipc, handlers } = fakeIpc();
    registerIpcHandlers(ipc, deps());
    expect([...handlers.keys()].sort()).toEqual(Object.values(IpcChannels).sort());
  });

  it('ping round-trips and rejects bad input', async () => {
    const { ipc, invoke } = fakeIpc();
    registerIpcHandlers(ipc, deps());
    expect(await invoke(IpcChannels.ping, 'hello')).toBe('pong: hello');
    expect(() => ping(42)).toThrow(TypeError);
    expect(() => ping('x'.repeat(201))).toThrow(TypeError);
  });

  it('validates playlist edits', async () => {
    const { ipc, invoke } = fakeIpc();
    const d = deps();
    registerIpcHandlers(ipc, d);
    const bad = { ok: false, error: { code: 'invalid-input' } };
    expect(
      await invoke(IpcChannels.editPlaylist, { op: 'create', name: '  ', trackIds: [] }),
    ).toMatchObject(bad);
    expect(
      await invoke(IpcChannels.editPlaylist, { op: 'explode', playlistId: 'p' }),
    ).toMatchObject(bad);
    expect(
      await invoke(IpcChannels.editPlaylist, { op: 'add', playlistId: 'p', trackIds: [] }),
    ).toMatchObject(bad);
    expect(
      await invoke(IpcChannels.editPlaylist, {
        op: 'move',
        playlistId: 'p',
        entryId: 'e',
        newIndex: -1,
      }),
    ).toMatchObject(bad);
    expect(d.services.editPlaylist).not.toHaveBeenCalled();
    expect(
      await invoke(IpcChannels.editPlaylist, {
        op: 'create',
        name: ' Road Trip ',
        trackIds: ['t1'],
      }),
    ).toMatchObject({ ok: true });
    expect(d.services.editPlaylist).toHaveBeenCalledWith({
      op: 'create',
      name: 'Road Trip',
      trackIds: ['t1'],
    });
  });

  it('wraps service results and validates input', async () => {
    const { ipc, invoke } = fakeIpc();
    const d = deps();
    registerIpcHandlers(ipc, d);
    expect(
      await invoke(IpcChannels.connectSource, { kind: 'jellyfin', url: 'https://jf.home' }),
    ).toEqual({
      ok: true,
      value: { id: 'id', kind: 'jellyfin', input: { kind: 'jellyfin', url: 'https://jf.home' } },
    });
    expect(await invoke(IpcChannels.connectSource, 42)).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(await invoke(IpcChannels.removeKid, '')).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(d.services.removeKid).not.toHaveBeenCalled();
    expect(await invoke(IpcChannels.setTheme, 'pink')).toMatchObject({
      ok: false,
      error: { code: 'invalid-input' },
    });
    expect(d.services.setTheme).not.toHaveBeenCalled();
    for (const bad of [{ bitrate: 1 }, { previewVolume: 5 }, { maxCardBytes: 1e15 }, { pin: null }])
      expect(await invoke(IpcChannels.setOptions, bad)).toMatchObject({
        error: { code: 'invalid-input' },
      });
    expect(d.services.setOptions).not.toHaveBeenCalled();
    expect(await invoke(IpcChannels.setOptions, { bitrate: 192_000 })).toMatchObject({ ok: true });
  });

  it('turns thrown service errors into error Results', async () => {
    const { ipc, invoke } = fakeIpc();
    registerIpcHandlers(
      ipc,
      deps({
        search: vi.fn(async () => {
          throw Object.assign(new Error('x'), {
            appError: { code: 'no-profile', message: 'No kid selected' },
          });
        }),
      }),
    );
    expect(await invoke(IpcChannels.search, 'lion')).toEqual({
      ok: false,
      error: { code: 'no-profile', message: 'No kid selected' },
    });
  });
});

describe('failure logging', () => {
  it('logs failed results in main with their code', async () => {
    const { ipc, invoke } = fakeIpc();
    const lines: string[] = [];
    registerIpcHandlers(ipc, {
      ...deps(),
      logMain: (level, m) => void lines.push(`${level} ${m}`),
    });
    await invoke(IpcChannels.connectSource, 42);
    expect(lines).toEqual(['warn connectSource failed: invalid-input: Invalid input']);
  });
});

describe('forwardLog', () => {
  it('clamps unknown levels to info and truncates long lines', () => {
    const lines: [string, string][] = [];
    const d = { log: (l: string, m: string) => void lines.push([l, m]) };
    forwardLog(d, 'error', 'boom');
    forwardLog(d, 'shout', 'x'.repeat(5000));
    forwardLog(d, 'warn', { a: 1 });
    expect(lines[0]).toEqual(['error', 'boom']);
    expect(lines[1]![0]).toBe('info');
    expect(lines[1]![1]).toHaveLength(4000);
    expect(lines[2]).toEqual(['warn', '{"a":1}']);
  });
});
