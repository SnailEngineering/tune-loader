import { z } from 'zod';
import { HexColor, IsoDate, MusicBrainzIds, SourceKind } from './common';

/**
 * Card manifest, stored at `<card>/.offline-syncer/manifest.json` (PLAN §5.7).
 * Bump MANIFEST_SCHEMA and add a migration in `migrateManifest` for breaking changes.
 */
export const MANIFEST_SCHEMA = 2 as const;

export const SelectionType = z.enum(['MusicAlbum', 'Playlist', 'Audio']);
export type SelectionType = z.infer<typeof SelectionType>;

/** Stable key for a selection, used in `files[].ownedBy`: `<source>:<serverId>:<type>:<id>`. */
export function selectionKey(s: {
  source: SourceKind;
  serverId: string;
  type: SelectionType;
  id: string;
}): string {
  return `${s.source}:${s.serverId}:${s.type}:${s.id}`;
}

export const ManifestOwner = z.object({
  profileId: z.string().min(1),
  name: z.string().min(1).max(40),
  avatar: z.string().min(1),
  color: HexColor,
  /** The kid's own account on their source, so another computer can recognise them (PLAN Q2). */
  account: z
    .object({ source: SourceKind, serverId: z.string().min(1), userId: z.string().min(1) })
    .optional(),
});

export const ManifestSelection = z.object({
  source: SourceKind,
  serverId: z.string().min(1),
  type: SelectionType,
  id: z.string().min(1),
  name: z.string(),
  /** For a single song: the album it is on, to look it up by. Older versions drop it. */
  albumId: z.string().min(1).optional(),
  addedAt: IsoDate,
  musicBrainz: MusicBrainzIds.optional(),
  /** Set when the kid's account can no longer see the item (restrictions tightened, item deleted). */
  unavailableSince: IsoDate.optional(),
  /** The kid took it off; its files go at the next sync, then the selection is dropped. */
  remove: z.boolean().optional(),
  /**
   * Set when the card changed hands: the new kid may see less of it, so this pick only gains
   * songs until it is taken off. Older versions drop it.
   */
  keepSongs: z.boolean().optional(),
  /** Estimated bytes it still adds (for the pick-time space check). */
  estimatedBytes: z.number().int().nonnegative().optional(),
  // The three below are missing on cards older versions wrote (they drop them): see `picks.ts`.
  /** What the source said this pick holds, when last asked. */
  content: z.object({ hash: z.string(), songs: z.number().int().nonnegative() }).optional(),
  /** The `content.hash` that is completely on the card. */
  loaded: z.string().optional(),
  /** Songs that couldn't be copied in the last load that ran to its end. */
  failedSongs: z.number().int().positive().optional(),
});
export type ManifestSelection = z.infer<typeof ManifestSelection>;

export const ManifestFile = z.object({
  /** Card-relative POSIX path, e.g. `Music/Artist/Album/01 - Title.mp3`. */
  path: z
    .string()
    .min(1)
    .refine((p) => !p.startsWith('/') && !p.split('/').includes('..') && !p.includes('\\'), {
      message: 'path must be card-relative POSIX without ..',
    }),
  source: SourceKind,
  serverId: z.string().min(1),
  itemId: z.string().min(1),
  /** The track's album: folders belong to one album, so paths stay stable across syncs. */
  albumId: z.string().min(1).optional(),
  musicBrainz: MusicBrainzIds.optional(),
  /** Selection keys (see `selectionKey`) that need this file. Deleted when this becomes empty. */
  ownedBy: z.array(z.string().min(1)).min(1),
  size: z.number().int().nonnegative(),
  /** `etag`: the track's `stamp`, if its source gives one. */
  origin: z.object({ container: z.string(), etag: z.string().optional() }),
  output: z.object({
    codec: z.string(),
    bitrate: z.number().int().positive().optional(),
    transcoded: z.boolean(),
  }),
  writtenAt: IsoDate,
});
export type ManifestFile = z.infer<typeof ManifestFile>;

export const ManifestPlaylist = z.object({
  source: SourceKind,
  serverId: z.string().min(1),
  id: z.string().min(1),
  path: z.string().min(1),
});

/** A `folder.jpg` Tune Loader wrote into an album folder. */
export const ManifestArtwork = z.object({
  path: z.string().min(1),
  size: z.number().int().nonnegative(),
});

export const InProgress = z
  .object({
    jobId: z.string().min(1),
    startedAt: IsoDate,
    /** Card-relative paths still to write, in order. */
    pending: z.array(z.string()),
    /** Whether we have made `pending[0]` yet; not said by versions that didn't record it. */
    created: z.boolean().optional(),
  })
  .nullable();

export const CardManifest = z.object({
  schema: z.literal(MANIFEST_SCHEMA),
  app: z.object({ name: z.string(), version: z.string() }),
  cardId: z.uuid(),
  owner: ManifestOwner,
  servers: z.array(z.object({ source: SourceKind, id: z.string().min(1), name: z.string() })),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  volumeHint: z
    .object({
      uuid: z.string().optional(),
      fs: z.string().optional(),
      sizeBytes: z.number().int().nonnegative().optional(),
    })
    .optional(),
  layout: z.object({
    preset: z.string().min(1),
    musicRoot: z.string().min(1),
    asciiOnly: z.boolean(),
    sanitizerVersion: z.number().int().positive(),
  }),
  selections: z.array(ManifestSelection),
  files: z.array(ManifestFile),
  playlists: z.array(ManifestPlaylist),
  artwork: z.array(ManifestArtwork).optional(),
  inProgress: InProgress,
  /** "Other stuff" folders/files (card-relative paths) the kid picked to take off at the next load. */
  removeOther: z.array(z.string().min(1)).optional(),
});
export type CardManifest = z.infer<typeof CardManifest>;

interface V1Manifest {
  owner?: { jellyfinUserId?: string };
  servers?: { id?: string }[];
}

/** Schema 1 only knew Jellyfin: `owner.jellyfinUserId` became `owner.account`. */
function fromV1(raw: V1Manifest): unknown {
  const { jellyfinUserId, ...owner } = raw.owner ?? {};
  const serverId = raw.servers?.[0]?.id;
  return {
    ...raw,
    schema: MANIFEST_SCHEMA,
    owner:
      jellyfinUserId && serverId
        ? { ...owner, account: { source: 'jellyfin', serverId, userId: jellyfinUserId } }
        : owner,
  };
}

/** Parse any stored manifest, migrating older schemas forward. Throws on invalid data. */
export function migrateManifest(raw: unknown): CardManifest {
  if (typeof raw !== 'object' || raw === null) throw new Error('manifest is not an object');
  const schema = (raw as { schema?: unknown }).schema;
  if (schema === MANIFEST_SCHEMA) return CardManifest.parse(raw);
  if (schema === 1) return CardManifest.parse(fromV1(raw as V1Manifest));
  throw new Error(`unsupported manifest schema: ${String(schema)}`);
}
