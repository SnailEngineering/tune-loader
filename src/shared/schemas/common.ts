import { z } from 'zod';

/** Where an item came from (PLAN Q9: Jellyfin now, Audiobookshelf later). */
export const SourceKind = z.enum(['jellyfin', 'audiobookshelf']);
export type SourceKind = z.infer<typeof SourceKind>;

export const IsoDate = z.iso.datetime({ offset: true });

/** #RRGGBB */
export const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** MusicBrainz IDs carried through from Picard tags via Jellyfin ProviderIds (PLAN Q4). */
export const MusicBrainzIds = z
  .object({
    album: z.uuid().optional(),
    releaseGroup: z.uuid().optional(),
    albumArtist: z.uuid().optional(),
    track: z.uuid().optional(),
  })
  .partial();
export type MusicBrainzIds = z.infer<typeof MusicBrainzIds>;
