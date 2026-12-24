import { z } from 'zod';
import { HexColor } from './common';

/**
 * Per-computer settings at `userData/settings.json` (PLAN §3.3).
 * Secrets (server tokens) are NOT stored here; they live in `secrets.json` via safeStorage.
 */
export const SETTINGS_SCHEMA = 2 as const;

const AudiobookshelfAccount = z.object({
  kind: z.literal('audiobookshelf'),
  sourceId: z.string().min(1),
  userId: z.string().min(1),
  userName: z.string().min(1),
});
export type AudiobookshelfAccount = z.infer<typeof AudiobookshelfAccount>;

/** Which source a kid uses, and as whom (docs/SOURCES.md). Secrets are kept elsewhere. */
export const KidAccount = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('jellyfin'),
    sourceId: z.string().min(1),
    userId: z.string().min(1),
    userName: z.string().min(1),
  }),
  z.object({
    kind: z.literal('plex'),
    sourceId: z.string().min(1),
    /** Plex Home user UUID. */
    userId: z.string().min(1),
    userName: z.string().min(1),
  }),
  z.object({
    kind: z.literal('folder'),
    sourceId: z.string().min(1),
    /** Folders have no accounts: the kid's name stands in for one. */
    userId: z.string().min(1),
    /** Top-level folders this kid may see; empty = everything. */
    folders: z.array(z.string().min(1)),
  }),
  AudiobookshelfAccount,
]);
export type KidAccount = z.infer<typeof KidAccount>;

export const KidProfile = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(40),
  avatar: z.string().min(1),
  color: HexColor,
  account: KidAccount.optional(),
  /** Audiobooks on top of the music in `account`. */
  books: AudiobookshelfAccount.optional(),
});
export type KidProfile = z.infer<typeof KidProfile>;

/** A place music comes from. `id` is the server's own ID, or one made up for a folder. */
export const MusicSource = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('jellyfin'),
    id: z.string().min(1),
    name: z.string(),
    /** The HTTPS address the parent typed, e.g. https://jellyfin.home.example (PLAN Q3). */
    url: z.url(),
    version: z.string(),
  }),
  z.object({
    kind: z.literal('plex'),
    id: z.string().min(1),
    name: z.string(),
    /** The address that worked last; looked up again at plex.tv when it stops working. */
    url: z.url(),
    version: z.string(),
  }),
  z.object({
    kind: z.literal('folder'),
    id: z.string().min(1),
    name: z.string(),
    /** Absolute path, on this computer or a connected network drive. */
    path: z.string().min(1),
    /** The volume it was last seen on (`musicDrives.ts`); null: on none; missing: not known. */
    onVolume: z.string().min(1).nullable().optional(),
  }),
  z.object({
    kind: z.literal('audiobookshelf'),
    /** Made up from the address: these servers have no ID of their own. */
    id: z.string().min(1),
    name: z.string(),
    url: z.url(),
    version: z.string(),
  }),
]);
export type MusicSource = z.infer<typeof MusicSource>;

export const PinHash = z.object({
  algo: z.literal('scrypt'),
  salt: z.string().min(1),
  hash: z.string().min(1),
  N: z.number().int().positive(),
  r: z.number().int().positive(),
  p: z.number().int().positive(),
});

/** Light or dark; 'system' follows the computer. */
export const Theme = z.enum(['system', 'light', 'dark']);
export type Theme = z.infer<typeof Theme>;

export const Settings = z.object({
  schema: z.literal(SETTINGS_SCHEMA),
  /** Stable per-install ID sent to servers as the device ID (PLAN §3.2). */
  deviceId: z.string().min(8),
  sources: z.array(MusicSource),
  profiles: z.array(KidProfile),
  pin: PinHash.nullable(),
  player: z.object({
    preset: z.string().min(1),
    /** Transcode bitrate in bits/s (PLAN Q5: 320k CBR). */
    bitrate: z.number().int().min(64_000).max(320_000),
  }),
  permissions: z.object({
    /** PLAN Q13: kids can remove anything by default. */
    removeOtherStuffNeedsPin: z.boolean(),
    allRemovalsNeedPin: z.boolean(),
    claimNeedsPin: z.boolean(),
    allowPlayerInternalStorage: z.boolean(),
  }),
  preview: z.object({
    /** 0..1, PLAN Q22 default 0.7. */
    volumeCap: z.number().min(0).max(1),
    clipSeconds: z.number().int().positive().nullable(),
  }),
  drives: z.object({
    maxEligibleBytes: z.number().int().positive(),
    trustedVolumeIds: z.array(z.string()),
  }),
  ui: z.object({ liteMode: z.boolean(), theme: Theme.default('system') }),
});
export type Settings = z.infer<typeof Settings>;

export function defaultSettings(): Settings {
  return {
    schema: SETTINGS_SCHEMA,
    deviceId: `tl-${globalThis.crypto.randomUUID()}`,
    sources: [],
    profiles: [],
    pin: null,
    player: { preset: 'innioasis-y2', bitrate: 320_000 },
    permissions: {
      removeOtherStuffNeedsPin: false,
      allRemovalsNeedPin: false,
      claimNeedsPin: false,
      allowPlayerInternalStorage: false,
    },
    preview: { volumeCap: 0.7, clipSeconds: null },
    drives: { maxEligibleBytes: 256 * 1024 ** 3, trustedVolumeIds: [] },
    ui: { liteMode: false, theme: 'system' },
  };
}

interface V1Settings {
  server?: { url: string; id: string; name: string; version: string } | null;
  profiles?: { jellyfin?: { userId: string; userName: string } }[];
}

/** Parse stored settings, migrating schema 1 (one Jellyfin server). Throws on invalid data. */
export function migrateSettings(raw: unknown): Settings {
  if ((raw as { schema?: unknown } | null)?.schema !== 1) return Settings.parse(raw);
  const { server, profiles, ...rest } = raw as V1Settings;
  return Settings.parse({
    ...rest,
    schema: SETTINGS_SCHEMA,
    sources: server
      ? [
          {
            kind: 'jellyfin',
            id: server.id,
            name: server.name,
            url: server.url,
            version: server.version,
          },
        ]
      : [],
    profiles: (profiles ?? []).map(({ jellyfin, ...p }) =>
      jellyfin && server
        ? { ...p, account: { kind: 'jellyfin', sourceId: server.id, ...jellyfin } }
        : p,
    ),
  });
}
