import { extname, posix } from 'node:path';
import { parseFile, type IAudioMetadata } from 'music-metadata';
import type { Track } from '@shared/library';
import type { MusicBrainzIds } from '@shared/schemas/common';

/** Tags and format facts of one local audio file, as stored in the folder index. */
export interface FileTags {
  title?: string;
  artists: string[];
  album?: string;
  albumArtist?: string;
  compilation?: boolean;
  trackNumber?: number;
  discNumber?: number;
  year?: number;
  genres: string[];
  durationMs: number;
  file: Omit<Track['file'], 'sizeBytes'>;
  musicBrainz?: MusicBrainzIds;
}

export const AUDIO_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  wma: 'audio/x-ms-wma',
};

export const extension = (name: string) => extname(name).slice(1).toLowerCase();

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const uuid = (v: string | string[] | undefined) => {
  const first = Array.isArray(v) ? v[0] : v;
  return first && UUID.test(first) ? first.toLowerCase() : undefined;
};

function codecOf(ext: string, codec: string | undefined): string | undefined {
  const c = (codec ?? '').toLowerCase();
  if (/layer 3|^mp3/.test(c)) return 'mp3';
  if (/layer [12]/.test(c)) return 'mp2';
  if (c.includes('flac')) return 'flac';
  if (c.includes('alac')) return 'alac';
  if (c.includes('aac')) return 'aac';
  if (c.includes('vorbis')) return 'vorbis';
  if (c.includes('opus')) return 'opus';
  if (c.includes('pcm')) return 'pcm';
  return c || (ext === 'mp3' ? 'mp3' : undefined);
}

export function toFileTags(name: string, m: IAudioMetadata): FileTags {
  const { common: c, format: f } = m;
  const ext = extension(name);
  const text = (s: string | undefined) => s?.trim() || undefined;
  const mb: MusicBrainzIds = {
    album: uuid(c.mbReleaseId),
    releaseGroup: uuid(c.mbReleaseGroupId),
    albumArtist: uuid(c.mbAlbumArtistId),
    track: uuid(c.mbReleaseTrackId) ?? uuid(c.mbRecordingId),
  };
  const artists = (c.artists?.length ? c.artists : [c.artist ?? '']).map((a) => a.trim());
  return {
    title: text(c.title),
    artists: artists.filter(Boolean),
    album: text(c.album),
    albumArtist: text(c.albumArtist),
    compilation: c.compilation || undefined,
    trackNumber: c.trackNumber,
    discNumber: c.discNumber,
    year: c.year,
    genres: (c.genres ?? []).map((g) => g.trim()).filter(Boolean),
    durationMs: Math.round((f.duration ?? 0) * 1000),
    file: {
      container: ext,
      codec: codecOf(ext, f.codec),
      bitrate: f.bitrate ? Math.round(f.bitrate) : undefined,
      sampleRate: f.sampleRate,
      channels: f.numberOfChannels,
    },
    musicBrainz: Object.values(mb).some(Boolean) ? mb : undefined,
  };
}

/** What we know when a file's tags can't be read: just its type. */
export const noTags = (name: string): FileTags => ({
  artists: [],
  genres: [],
  durationMs: 0,
  file: { container: extension(name), codec: extension(name) === 'mp3' ? 'mp3' : undefined },
});

export async function readFileTags(abs: string): Promise<FileTags> {
  return toFileTags(abs, await parseFile(abs, { duration: false, skipCovers: true }));
}

export async function readEmbeddedCover(abs: string): Promise<Buffer | null> {
  const pictures = (await parseFile(abs, { duration: false })).common.picture ?? [];
  const best = pictures.find((p) => /front/i.test(p.type ?? '')) ?? pictures[0];
  return best ? Buffer.from(best.data) : null;
}

const DISC_DIR = /^(?:cd|dis[ck])[ _-]*(\d{1,2})\b/i;

/** Facts from the path, for files with missing tags: `Artist/Album (1999)/CD2/03 - Title.mp3`. */
export function fromPath(rel: string): {
  /** The album's folder, with `CD1`-style folders folded into their parent. */
  albumDir: string;
  title: string;
  trackNumber?: number;
  discNumber?: number;
  album?: string;
  artist?: string;
  year?: number;
} {
  const dir = posix.dirname(rel) === '.' ? '' : posix.dirname(rel);
  const disc = DISC_DIR.exec(posix.basename(dir));
  const parent = posix.dirname(dir);
  const albumDir = disc && parent !== '.' ? parent : dir;
  const stem = posix.basename(rel, posix.extname(rel));
  const numbered = /^(?:(\d{1,2})-)?(\d{1,3})(?:\s*[-._]\s*|\s+)(.+)$/.exec(stem);
  const parts = albumDir.split('/').filter(Boolean);
  const folder = parts.at(-1);
  const year = folder && /\((\d{4})\)\s*$/.exec(folder);
  return {
    albumDir,
    title: (numbered?.[3] ?? stem).trim(),
    trackNumber: numbered ? Number(numbered[2]) : undefined,
    discNumber: disc ? Number(disc[1]) : numbered?.[1] ? Number(numbered[1]) : undefined,
    album: folder?.replace(/\s*\(\d{4}\)\s*$/, '') || folder,
    artist: parts.length >= 2 ? parts.at(-2) : undefined,
    year: year ? Number(year[1]) : undefined,
  };
}
