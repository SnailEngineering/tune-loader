import type { AlbumSummary, Track } from '@shared/library';

/** Audiobookshelf's answers → our types, and how a book is cut into files for a player. */

export interface AbsItem {
  id: string;
  addedAt?: number;
  updatedAt?: number;
  isMissing?: boolean;
  isInvalid?: boolean;
  media: {
    metadata: {
      title?: string | null;
      titleIgnorePrefix?: string | null;
      authorName?: string | null;
      authors?: { name: string }[];
      publishedYear?: string | null;
    };
    coverPath?: string | null;
    numTracks?: number;
    numChapters?: number;
    duration?: number;
    chapters?: { start: number; end: number; title?: string }[];
    tracks?: AbsFile[];
  };
}

export interface AbsFile {
  index: number;
  ino: string;
  startOffset: number;
  duration: number;
  bitRate?: number | null;
  codec?: string | null;
  channels?: number | null;
  metadata: { filename: string; ext?: string; size?: number };
}

/** One file on the card: a whole original, or a stretch of one (seconds from its start). */
export interface BookPart {
  file: AbsFile;
  title: string;
  /** Absent = the whole file. */
  cut?: { start: number; end: number };
}

/** Longer stretches get split, so a lost place on a simple player costs less. */
const LONGEST_S = 60 * 60;
const PIECE_S = 30 * 60;

const PREFIX = 'abs-';
export const isBookId = (id: string) => id.startsWith(PREFIX);
export const bookId = (itemId: string) => `${PREFIX}${itemId}`;
export const partId = (itemId: string, n: number) => `${PREFIX}${itemId}-${n}`;

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const ID = new RegExp(`^${PREFIX}(${UUID})(?:-(\\d{1,5}))?$`, 'i');

export function parseBookId(id: string): { itemId: string; part?: number } | null {
  const m = ID.exec(id);
  return m ? { itemId: m[1]!, part: m[2] === undefined ? undefined : Number(m[2]) } : null;
}

const year = (s: string | null | undefined) => {
  const n = Number(/^\d{4}/.exec(s ?? '')?.[0]);
  return n || undefined;
};
const title = (i: AbsItem) => i.media.metadata.title?.trim() || 'Untitled book';
const author = (i: AbsItem) =>
  i.media.metadata.authors?.map((a) => a.name).join(', ') ||
  i.media.metadata.authorName?.trim() ||
  'Unknown Author';
const imageTag = (i: AbsItem) => (i.media.coverPath ? String(i.updatedAt ?? 0) : undefined);

/**
 * How many parts a book has, as near as the list of books can say. It is only compared with what is
 * on a card: if it differs, the book itself is asked for. So a guess that is off (hours without
 * chapters, cut into pieces) costs a question, not a mistake.
 */
const partCount = ({ media: { numTracks = 0, numChapters = 0 } }: AbsItem) =>
  Math.max(numTracks, numChapters) || undefined;

export function toBook(serverId: string, i: AbsItem): AlbumSummary {
  return {
    source: 'audiobookshelf',
    serverId,
    id: bookId(i.id),
    kind: 'book',
    name: title(i),
    sortName: i.media.metadata.titleIgnorePrefix?.trim() || title(i),
    albumArtist: author(i),
    albumArtistIds: [],
    year: year(i.media.metadata.publishedYear),
    trackCount: partCount(i),
    durationMs: Math.round((i.media.duration ?? 0) * 1000),
    imageTag: imageTag(i),
    addedAt: i.addedAt ? new Date(i.addedAt).toISOString() : undefined,
  };
}

const isMp3 = (f: AbsFile) => f.codec === 'mp3';
const plainName = (f: AbsFile) => f.metadata.filename.replace(/\.[^.]+$/, '');

/** Cut anything too long into pieces of about half an hour. */
function pieces(part: Required<BookPart>): BookPart[] {
  const { start, end } = part.cut;
  const length = end - start;
  if (length <= LONGEST_S) return [part];
  const n = Math.ceil(length / PIECE_S);
  return Array.from({ length: n }, (_, i) => ({
    file: part.file,
    title: `${part.title} (${i + 1} of ${n})`,
    cut: { start: start + (length * i) / n, end: start + (length * (i + 1)) / n },
  }));
}

/**
 * One card file per chapter. MP3s that are already one file per chapter (or a few chapters
 * each) are used as they are; a single big file is cut at its chapter marks.
 */
export function bookParts(i: AbsItem): BookPart[] {
  const files = [...(i.media.tracks ?? [])].sort((a, b) => a.index - b.index);
  const chapters = [...(i.media.chapters ?? [])].sort((a, b) => a.start - b.start);
  return files.flatMap((file): BookPart[] => {
    const from = file.startOffset;
    const marks: { start: number; title: string }[] = [];
    for (const c of chapters) {
      const start = c.start - from;
      if (start < -1 || start > file.duration - 1) continue;
      if (marks.length && start - marks.at(-1)!.start < 1) continue;
      marks.push({ start: Math.max(0, start), title: c.title?.trim() ?? '' });
    }
    if (marks.length > 1 && (files.length === 1 || !isMp3(file))) {
      return marks.flatMap((m, n) =>
        pieces({
          file,
          title: m.title || `Chapter ${n + 1}`,
          cut: { start: n ? m.start : 0, end: marks[n + 1]?.start ?? file.duration },
        }),
      );
    }
    const own = marks[0] && marks[0].start < 1 ? marks[0].title : '';
    const name = own || (files.length === 1 ? title(i) : plainName(file));
    if (isMp3(file)) return [{ file, title: name }];
    return pieces({ file, title: name, cut: { start: 0, end: file.duration } });
  });
}

export function toTracks(serverId: string, i: AbsItem): Track[] {
  return bookParts(i).map(({ file, title: name, cut }, n) => ({
    source: 'audiobookshelf',
    serverId,
    id: partId(i.id, n),
    albumId: bookId(i.id),
    album: title(i),
    book: true,
    name,
    artists: [author(i)],
    albumArtist: author(i),
    trackNumber: n + 1,
    year: year(i.media.metadata.publishedYear),
    genres: ['Audiobook'],
    durationMs: Math.round((cut ? cut.end - cut.start : file.duration) * 1000),
    // Parts are only numbered: a new chapter in the middle moves the others along.
    stamp: [cut?.start ?? 0, cut?.end ?? file.duration]
      .map((s) => Math.round(file.startOffset + s))
      .join('-'),
    previewFrom: cut && { startS: cut.start, endS: cut.end },
    file: {
      container: (file.metadata.ext ?? '').replace('.', '').toLowerCase() || 'unknown',
      codec: file.codec ?? undefined,
      bitrate: file.bitRate ?? undefined,
      channels: file.channels ?? undefined,
      // A stretch has no size of its own, which also makes it always get converted.
      sizeBytes: cut ? undefined : file.metadata.size,
    },
    imageTag: imageTag(i),
  }));
}
