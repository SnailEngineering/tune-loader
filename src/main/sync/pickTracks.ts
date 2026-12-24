import type { Track } from '@shared/library';
import type { ManifestSelection } from '@shared/schemas/manifest';
import { NetError } from '../net/errors';
import type { ContentSource } from '../sources/contentSource';

type Pick = { type: ManifestSelection['type']; id: string; name: string; albumId?: string };

const gone = (err: unknown) =>
  err instanceof NetError && (err.code === 'not-found' || err.code === 'forbidden');

/**
 * The songs a pick stands for, as its source has them now. A single song is looked up on its
 * album, as sources can't be asked for one by its ID; `albumTracks` lets a load ask only once
 * for an album that several songs come from.
 */
export async function pickTracks(
  source: ContentSource,
  pick: Pick,
  albumTracks: (albumId: string) => Promise<Track[]> = (id) => source.albumTracks(id),
): Promise<Track[]> {
  if (pick.type === 'MusicAlbum') return albumTracks(pick.id);
  if (pick.type === 'Playlist') return (await source.playlistEntries(pick.id)).map((e) => e.track);
  const isIt = (t: Track) => t.id === pick.id;
  const onAlbum = pick.albumId
    ? await albumTracks(pick.albumId).catch((err: unknown) => {
        if (gone(err)) return [];
        throw err;
      })
    : [];
  // It has no album, or has moved to another.
  const song = onAlbum.find(isIt) ?? (await source.search(pick.name)).tracks.find(isIt);
  if (!song) throw new NetError('not-found', 'song not found');
  return [song];
}
