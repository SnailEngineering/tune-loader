#!/usr/bin/env node
/**
 * Generate a small, tagged test music library with ffmpeg (PLAN Phase 1 dev fixture, §6).
 * Tracks are short sine tones; tags mimic MusicBrainz Picard output, including MBIDs.
 *
 *   node scripts/dev-jellyfin/generate-library.mjs [outDir] [--bulk N]
 *
 * Layout: <outDir>/kids-music/... and <outDir>/family-music/...
 * --bulk N adds N extra small albums to kids-music for performance tests.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const bulkIdx = args.indexOf('--bulk');
const bulk = bulkIdx >= 0 ? Number(args[bulkIdx + 1]) : 0;
const outDir =
  args.find((a, i) => !a.startsWith('--') && i !== bulkIdx + 1) ?? '.dev/jellyfin/media';

/** Deterministic UUID from a string, so MBIDs are stable across regenerations. */
function fakeMbid(seed) {
  const h = createHash('sha1').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Characters that are illegal on FAT32 can't be in our *source* filenames on every host FS, so
 *  they live in tags only (the sanitizer is tested against tag-derived names). */
function safeName(s) {
  return s.replace(/[<>:"/\\|?*]/g, '_');
}

const ALBUMS = [
  {
    lib: 'kids-music',
    artist: 'Sunny Band',
    album: 'Happy Songs',
    year: 2019,
    fmt: 'flac',
    color: 'gold',
    tracks: ['Good Morning Sun', 'Jump Around', 'Rainy Day Dance', 'Goodnight Moon'],
  },
  {
    lib: 'kids-music',
    artist: 'Lion Pride',
    album: 'The Lion Story',
    year: 1994,
    fmt: 'mp3-cbr',
    color: 'orange',
    tracks: ['Circle of Friends', 'Roar Loud', 'Savannah Sunset'],
  },
  {
    lib: 'kids-music',
    artist: 'Various Artists',
    album: 'Kids Party Mix',
    year: 2021,
    fmt: 'flac',
    color: 'hotpink',
    compilation: true,
    tracks: [
      ['Party Starter', 'DJ Bubbles'],
      ['Silly Song', 'The Gigglers'],
      ['Freeze Dance', 'Sunny Band'],
    ],
  },
  {
    lib: 'kids-music',
    artist: 'Ñandú Ünïcode',
    album: 'Café Señor: Ça Va?',
    year: 2020,
    fmt: 'mp3-vbr',
    color: 'teal',
    tracks: [
      'Qué Tal? / Sí*',
      'Über "Cool" <Song>',
      'CON',
      'Trailing dot.',
      'A Very Long Title That Goes On And On And On Well Past What Any Small Player Screen Could Ever Show',
    ],
  },
  {
    lib: 'kids-music',
    artist: 'Twin Drums',
    album: 'Double Trouble',
    year: 2018,
    fmt: 'flac',
    color: 'royalblue',
    discs: [
      ['Disc One Opener', 'Disc One Closer'],
      ['Disc Two Opener', 'Disc Two Closer'],
    ],
  },
  {
    lib: 'family-music',
    artist: 'Grown Up Band',
    album: 'Late Night',
    year: 2015,
    fmt: 'm4a',
    color: 'midnightblue',
    tracks: ['Quiet Jazz', 'Slow Blues'],
  },
  {
    lib: 'family-music',
    artist: 'Grown Up Band',
    album: 'Morning Coffee',
    year: 2016,
    fmt: 'mp3-vbr',
    color: 'saddlebrown',
    tracks: ['Espresso', 'Latte'],
  },
];

for (let i = 1; i <= bulk; i++) {
  ALBUMS.push({
    lib: 'kids-music',
    artist: `Bulk Artist ${String(Math.ceil(i / 5)).padStart(3, '0')}`,
    album: `Bulk Album ${String(i).padStart(4, '0')}`,
    year: 2000 + (i % 25),
    fmt: 'mp3-cbr',
    color: ['red', 'green', 'blue', 'purple', 'gray'][i % 5],
    tracks: ['One', 'Two'],
    seconds: 2,
  });
}

const FORMAT = {
  flac: { ext: 'flac', codec: ['-c:a', 'flac'] },
  'mp3-cbr': { ext: 'mp3', codec: ['-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '3'] },
  'mp3-vbr': { ext: 'mp3', codec: ['-c:a', 'libmp3lame', '-q:a', '2', '-id3v2_version', '3'] },
  m4a: { ext: 'm4a', codec: ['-c:a', 'aac', '-b:a', '192k', '-movflags', 'use_metadata_tags'] },
};

/** Picard's tag names differ per container: Vorbis comments vs ID3 TXXX / MP4 freeform. */
function mbTags(ext, ids) {
  if (ext === 'flac') {
    return {
      MUSICBRAINZ_ALBUMID: ids.album,
      MUSICBRAINZ_ALBUMARTISTID: ids.albumArtist,
      MUSICBRAINZ_RELEASEGROUPID: ids.releaseGroup,
      MUSICBRAINZ_RELEASETRACKID: ids.releaseTrack,
    };
  }
  return {
    'MusicBrainz Album Id': ids.album,
    'MusicBrainz Album Artist Id': ids.albumArtist,
    'MusicBrainz Release Group Id': ids.releaseGroup,
    'MusicBrainz Release Track Id': ids.releaseTrack,
  };
}

function ffmpeg(argv) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...argv], {
    stdio: 'inherit',
  });
}

let made = 0;
for (const a of ALBUMS) {
  const albumArtist = a.artist;
  const dir = join(outDir, a.lib, safeName(albumArtist), `${safeName(a.album)} (${a.year})`);
  mkdirSync(dir, { recursive: true });
  const cover = join(dir, 'cover.jpg');
  if (!existsSync(cover))
    ffmpeg(['-f', 'lavfi', '-i', `color=c=${a.color}:s=600x600`, '-frames:v', '1', cover]);

  const albumMbid = fakeMbid(`album:${a.artist}:${a.album}`);
  const discs = a.discs ?? [a.tracks];
  const totalDiscs = discs.length;
  discs.forEach((tracks, dIdx) => {
    tracks.forEach((t, tIdx) => {
      const [title, trackArtist] = Array.isArray(t) ? t : [t, a.artist];
      const fmt = FORMAT[a.fmt];
      const prefix = totalDiscs > 1 ? `${dIdx + 1}-` : '';
      const file = join(
        dir,
        `${prefix}${String(tIdx + 1).padStart(2, '0')} - ${safeName(title)}.${fmt.ext}`,
      );
      if (existsSync(file)) return;
      const freq = 220 + ((tIdx * 3 + dIdx * 7 + made) % 24) * 20;
      const meta = {
        title,
        artist: trackArtist,
        album_artist: albumArtist,
        album: a.album,
        date: String(a.year),
        track: `${tIdx + 1}/${tracks.length}`,
        disc: `${dIdx + 1}/${totalDiscs}`,
        genre: a.lib === 'kids-music' ? 'Children' : 'Jazz',
        ...(a.compilation ? { compilation: '1' } : {}),
        ...mbTags(fmt.ext, {
          album: albumMbid,
          albumArtist: fakeMbid(`artist:${albumArtist}`),
          releaseGroup: fakeMbid(`rg:${a.artist}:${a.album}`),
          releaseTrack: fakeMbid(`track:${a.album}:${dIdx}:${tIdx}`),
        }),
      };
      const metaArgs = Object.entries(meta).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
      ffmpeg([
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=${freq}:sample_rate=44100:duration=${a.seconds ?? 6}`,
        '-ac',
        '2',
        ...fmt.codec,
        ...metaArgs,
        file,
      ]);
      made++;
    });
  });
}
console.log(`Library ready in ${outDir} (${ALBUMS.length} albums, ${made} new tracks).`);
