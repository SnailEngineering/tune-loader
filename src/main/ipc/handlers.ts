import { z } from 'zod';
import type { AppInfo, LogLevel, Result, UpdateView } from '@shared/ipc';
import { IpcChannels, LogLevels } from '@shared/ipc';
import { Theme } from '@shared/schemas/settings';
import { asResult, type AppServices } from '../app/services';

/** Minimal surface of `ipcMain` we use, so handlers can be tested without Electron. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export interface HandlerDeps {
  appInfo: () => AppInfo;
  log: (level: LogLevel, message: string) => void;
  updates: { status: () => UpdateView | null; open: () => Promise<null> };
  /** Main-process logger for failed calls (diagnostics; secrets are redacted by the logger). */
  logMain?: (level: 'warn' | 'error', message: string) => void;
  services: Pick<
    AppServices,
    | 'state'
    | 'connectSource'
    | 'removeSource'
    | 'pickFolder'
    | 'startPlexSignIn'
    | 'pollPlexSignIn'
    | 'accountChoices'
    | 'addKid'
    | 'removeKid'
    | 'editKid'
    | 'setTheme'
    | 'setOptions'
    | 'setKidBooks'
    | 'signInKid'
    | 'openLog'
    | 'setActiveProfile'
    | 'parentStatus'
    | 'unlockParent'
    | 'lockParent'
    | 'setParentPin'
    | 'library'
    | 'refreshLibrary'
    | 'albumTracks'
    | 'playlistEntries'
    | 'editPlaylist'
    | 'search'
    | 'cards'
    | 'selectCard'
    | 'claimCard'
    | 'restoreCard'
    | 'startCardOver'
    | 'ejectCards'
    | 'openCard'
    | 'changeCardOwner'
    | 'cardContents'
    | 'checkPicks'
    | 'setSelection'
    | 'otherStuff'
    | 'setOtherRemoval'
    | 'startSync'
    | 'cancelSync'
    | 'sawLoad'
  >;
}

const MAX_LOG_LINE = 4000;
const GB = 1024 ** 3;
const Id = z.string().min(1).max(200);
const PlaylistName = z.string().trim().min(1).max(100);
const Ids = z.array(Id).max(1000);
const PlaylistEditInput = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create'), name: PlaylistName, trackIds: Ids }),
  z.object({ op: z.literal('rename'), playlistId: Id, name: PlaylistName }),
  z.object({ op: z.literal('delete'), playlistId: Id }),
  z.object({ op: z.literal('add'), playlistId: Id, trackIds: Ids.min(1) }),
  z.object({ op: z.literal('remove'), playlistId: Id, entryIds: Ids.min(1) }),
  z.object({
    op: z.literal('move'),
    playlistId: Id,
    entryId: Id,
    newIndex: z.number().int().min(0).max(10_000),
  }),
]);
const BooksAccount = z.object({
  sourceId: Id,
  userName: z.string().min(1).max(200),
  password: z.string().max(500),
});
const PlexPin = z
  .string()
  .regex(/^\d{4}$/)
  .optional();
const SignInKid = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('jellyfin'),
    userName: z.string().min(1).max(200),
    password: z.string().max(500),
  }),
  z.object({ kind: z.literal('plex'), pin: PlexPin }),
]);
const Folders = z.array(z.string().min(1).max(500)).max(500);
const EditKid = z.object({
  name: z.string().max(40),
  avatar: z.string().min(1).max(40),
  color: z.string().max(10),
  folders: Folders.optional(),
});
const NewKid = z.object({
  name: z.string().max(40),
  avatar: z.string().min(1).max(40),
  color: z.string().max(10),
  account: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('jellyfin'),
      sourceId: Id,
      userName: z.string().min(1).max(200),
      password: z.string().max(500),
    }),
    z.object({
      kind: z.literal('plex'),
      sourceId: Id,
      userId: Id,
      pin: PlexPin,
    }),
    z.object({
      kind: z.literal('folder'),
      sourceId: Id,
      folders: Folders,
    }),
    BooksAccount.extend({ kind: z.literal('audiobookshelf') }),
  ]),
});
const OptionChanges = z
  .strictObject({
    player: z.string().max(40),
    bitrate: z.number().int().min(64_000).max(320_000),
    previewVolume: z.number().min(0.1).max(1),
    previewSeconds: z.number().int().min(5).max(600).nullable(),
    maxCardBytes: z
      .number()
      .int()
      .min(GB)
      .max(1024 * GB),
  })
  .partial();
const ConnectSource = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('jellyfin'), url: z.string().min(1).max(500) }),
  z.object({ kind: z.literal('plex'), serverId: Id }),
  z.object({
    kind: z.literal('folder'),
    path: z.string().min(1).max(2000),
    sourceId: Id.optional(),
  }),
  z.object({
    kind: z.literal('audiobookshelf'),
    url: z.string().min(1).max(500),
    sourceId: Id.optional(),
  }),
]);

export function ping(message: unknown): string {
  if (typeof message !== 'string' || message.length > 200) {
    throw new TypeError('ping expects a short string');
  }
  return `pong: ${message}`;
}

export function forwardLog(deps: Pick<HandlerDeps, 'log'>, level: unknown, message: unknown): void {
  const safeLevel: LogLevel = LogLevels.includes(level as LogLevel) ? (level as LogLevel) : 'info';
  const text = typeof message === 'string' ? message : JSON.stringify(message);
  deps.log(safeLevel, (text ?? '').slice(0, MAX_LOG_LINE));
}

/** Parse untrusted renderer input, turning validation failures into an invalid-input Result. */
async function validated<S extends z.ZodType, T>(
  schema: S,
  input: unknown,
  fn: (v: z.infer<S>) => Promise<T>,
): Promise<Result<T>> {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    return { ok: false, error: { code: 'invalid-input', message: 'Invalid input' } };
  return asResult(() => fn(parsed.data));
}

type Handlers = { [K in keyof typeof IpcChannels]: (...args: unknown[]) => unknown };

export function createHandlers(deps: HandlerDeps): Handlers {
  const s = deps.services;
  return {
    ping: (m) => ping(m),
    appInfo: () => deps.appInfo(),
    log: (level, message) => forwardLog(deps, level, message),
    getState: () => s.state(),
    connectSource: (input) => validated(ConnectSource, input, (v) => s.connectSource(v)),
    removeSource: (id) => validated(Id, id, (v) => s.removeSource(v)),
    pickFolder: () => asResult(() => s.pickFolder()),
    startPlexSignIn: () => asResult(() => s.startPlexSignIn()),
    pollPlexSignIn: () => asResult(() => s.pollPlexSignIn()),
    accountChoices: (id) => validated(Id, id, (v) => s.accountChoices(v)),
    addKid: (input) => validated(NewKid, input, (v) => s.addKid(v)),
    editKid: (id, changes) =>
      validated(z.tuple([Id, EditKid]), [id, changes], ([p, c]) => s.editKid(p, c)),
    removeKid: (id) => validated(Id, id, (v) => s.removeKid(v)),
    setTheme: (theme) => validated(Theme, theme, (v) => s.setTheme(v)),
    setOptions: (changes) => validated(OptionChanges, changes, (v) => s.setOptions(v)),
    setKidBooks: (id, account) =>
      validated(z.tuple([Id, BooksAccount.nullable()]), [id, account], ([p, a]) =>
        s.setKidBooks(p, a),
      ),
    signInKid: (id, account) =>
      validated(z.tuple([Id, SignInKid]), [id, account], ([p, a]) => s.signInKid(p, a)),
    setActiveProfile: (id) => validated(Id, id, (v) => s.setActiveProfile(v)),
    library: () => asResult(() => s.library()),
    refreshLibrary: () => asResult(() => s.refreshLibrary()),
    albumTracks: (id) => validated(Id, id, (v) => s.albumTracks(v)),
    playlistEntries: (id) => validated(Id, id, (v) => s.playlistEntries(v)),
    search: (term) => validated(z.string().max(200), term, (v) => s.search(v)),
    updateStatus: () => deps.updates.status(),
    openUpdate: () => asResult(() => deps.updates.open()),
    openLog: () => asResult(() => s.openLog()),
    parentStatus: () => s.parentStatus(),
    // Any string is "a wrong try" for unlock; length-capped so it can't be a huge payload.
    unlockParent: (pin) => validated(z.string().max(32), pin, (v) => s.unlockParent(v)),
    lockParent: () => asResult(() => s.lockParent()),
    setParentPin: (pin) =>
      validated(
        z
          .string()
          .regex(/^\d{4,8}$/)
          .nullable(),
        pin,
        (v) => s.setParentPin(v),
      ),
    editPlaylist: (edit) => validated(PlaylistEditInput, edit, (v) => s.editPlaylist(v)),
    cards: () => s.cards(),
    selectCard: (id) => validated(Id, id, (v) => s.selectCard(v)),
    claimCard: (volumeId, profileId) =>
      validated(z.tuple([Id, Id]), [volumeId, profileId], ([v, p]) => s.claimCard(v, p)),
    restoreCard: (id) => validated(Id, id, (v) => s.restoreCard(v)),
    startCardOver: (volumeId, profileId) =>
      validated(z.tuple([Id, Id]), [volumeId, profileId], ([v, p]) => s.startCardOver(v, p)),
    ejectCards: (ids) => validated(z.array(Id).min(1).max(50), ids, (v) => s.ejectCards(v)),
    changeCardOwner: (volumeId, profileId) =>
      validated(z.tuple([Id, Id]), [volumeId, profileId], ([v, p]) => s.changeCardOwner(v, p)),
    openCard: (id) => validated(Id, id, (v) => s.openCard(v)),
    cardContents: () => asResult(() => s.cardContents()),
    checkPicks: () => asResult(() => s.checkPicks()),
    setSelection: (input) =>
      validated(
        z.object({
          type: z.enum(['MusicAlbum', 'Playlist', 'Audio']),
          id: Id,
          albumId: Id.optional(),
          name: z.string().min(1).max(200),
          on: z.boolean(),
        }),
        input,
        (v) => s.setSelection(v),
      ),
    otherStuff: () => asResult(() => s.otherStuff()),
    setOtherRemoval: (id, on) =>
      validated(
        z.object({ id: z.string().regex(/^[0-9a-f]{16}$/), on: z.boolean() }),
        { id, on },
        (v) => s.setOtherRemoval(v.id, v.on),
      ),
    startSync: () => asResult(() => s.startSync()),
    cancelSync: () => asResult(() => s.cancelSync()),
    sawLoad: () => asResult(() => s.sawLoad()),
  };
}

function isFailedResult(v: unknown): v is { ok: false; error: { code: string; message: string } } {
  return !!v && typeof v === 'object' && (v as { ok?: unknown }).ok === false;
}

export function registerIpcHandlers(ipc: IpcMainLike, deps: HandlerDeps): void {
  const handlers = createHandlers(deps);
  for (const [method, channel] of Object.entries(IpcChannels) as [
    keyof typeof IpcChannels,
    string,
  ][]) {
    const handler = handlers[method];
    ipc.handle(channel, async (_event, ...args) => {
      const out = await handler(...args);
      if (isFailedResult(out)) {
        const level =
          out.error.code === 'internal' || out.error.code === 'bad-response' ? 'error' : 'warn';
        deps.logMain?.(level, `${method} failed: ${out.error.code}: ${out.error.message}`);
      }
      return out;
    });
  }
}
