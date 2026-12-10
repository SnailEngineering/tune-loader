import NodeID3 from 'node-id3';

/**
 * Tagging (PLAN §5.3): drop every existing tag, write ID3v2.3 (node-id3; UTF-16 text) and,
 * for presets that want it, an ID3v1.1 trailer. Works on buffers so it runs in staging.
 */

export interface TagData {
  title: string;
  artists: string[];
  album: string;
  albumArtist: string;
  trackNumber?: number;
  trackTotal?: number;
  discNumber?: number;
  discTotal?: number;
  year?: number;
  genre?: string;
  cover?: Buffer;
}

/** Remove a trailing ID3v1 tag (and an APEv2 tag before it, if any). */
export function stripTrailingTags(buf: Buffer): Buffer {
  let end = buf.length;
  if (end >= 128 && buf.toString('latin1', end - 128, end - 125) === 'TAG') end -= 128;
  if (end >= 32 && buf.toString('latin1', end - 32, end - 24) === 'APETAGEX') {
    const size = buf.readUInt32LE(end - 20); // includes footer, excludes header
    const flags = buf.readUInt32LE(end - 12);
    const hasHeader = (flags & 0x80000000) !== 0;
    end -= size + (hasHeader ? 32 : 0);
  }
  return end === buf.length ? buf : buf.subarray(0, Math.max(end, 0));
}

function latin1Field(s: string, len: number): Buffer {
  const out = Buffer.alloc(len, 0);
  const ascii = s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^ -ÿ]/g, '?');
  out.write(ascii.slice(0, len), 'latin1');
  return out;
}

export function id3v1(data: TagData): Buffer {
  return Buffer.concat([
    Buffer.from('TAG', 'latin1'),
    latin1Field(data.title, 30),
    latin1Field(data.artists.join(', ') || data.albumArtist, 30),
    latin1Field(data.album, 30),
    latin1Field(data.year ? String(data.year) : '', 4),
    latin1Field('', 28),
    Buffer.from([0, Math.min(data.trackNumber ?? 0, 255), 255]), // v1.1 track, genre unknown
  ]);
}

const pair = (n?: number, total?: number) =>
  n ? (total ? `${n}/${total}` : String(n)) : undefined;

export function tagMp3(audio: Buffer, data: TagData, opts: { v1: boolean }): Buffer {
  const tags: NodeID3.Tags = {
    title: data.title,
    artist: data.artists.join(', ') || data.albumArtist,
    album: data.album,
    performerInfo: data.albumArtist, // TPE2: what players group albums by
    trackNumber: pair(data.trackNumber, data.trackTotal),
    partOfSet: pair(data.discNumber, data.discTotal),
    year: data.year ? String(data.year) : undefined,
    genre: data.genre,
    image: data.cover
      ? {
          mime: 'image/jpeg',
          type: { id: 3, name: 'front cover' },
          description: '',
          imageBuffer: data.cover,
        }
      : undefined,
  };
  const clean = stripTrailingTags(audio);
  const tagged = NodeID3.write(tags, clean); // also replaces any existing ID3v2 tag
  return opts.v1 ? Buffer.concat([tagged, id3v1(data)]) : tagged;
}
