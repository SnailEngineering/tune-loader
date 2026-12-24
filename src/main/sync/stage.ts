import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MusicBrainzIds } from '@shared/schemas/common';
import type { ContentSource } from '../sources/contentSource';
import { NetError, toNetError } from '../net/errors';
import { mp3Duration } from './mp3';
import type { PlannedAdd } from './planner';
import type { PlayerPreset } from './presets';
import { tagMp3 } from './tagger';

/**
 * Staging (PLAN §5.5): download one album into a local folder, 2 tracks at a time, verify and
 * tag there. Only finished, tagged files ever get copied to the card.
 */

export interface StagedTrack {
  add: PlannedAdd;
  /** Local staged file, or null if the track failed. */
  file: string | null;
  size: number;
  error?: string;
}

export interface StageOptions {
  dir: string;
  preset: PlayerPreset;
  signal?: AbortSignal;
  retries?: number;
  /** Backoff before retry n (1-based); injectable for tests. */
  delay?: (attempt: number) => Promise<void>;
  onTrackStaged?: (t: StagedTrack) => void;
  findCover?: FindCover;
}

const MAX_ART_BYTES = 150 * 1024;
const DURATION_TOLERANCE_S = 2;

class Truncated extends Error {}

async function readBody(res: Response, signal?: AbortSignal): Promise<Buffer> {
  const bytes = await res.arrayBuffer().catch((err: unknown) => {
    // A connection that drops half way is a network error, worth another try.
    throw signal?.aborted ? err : toNetError(err);
  });
  const buf = Buffer.from(bytes);
  signal?.throwIfAborted();
  return buf;
}

/** Finds a cover elsewhere for albums the source has none for (`CoverFinder.find`). */
export type FindCover = (
  mb: MusicBrainzIds | undefined,
  px: number,
  quality: number,
  signal?: AbortSignal,
) => Promise<Buffer | null>;

/** Album cover as a JPEG ≤ 150 KB at the preset size, or null (no art is fine). */
export async function fetchAlbumArt(
  source: ContentSource,
  albumId: string,
  px: number,
  signal?: AbortSignal,
  fallback?: () => ReturnType<FindCover>,
): Promise<Buffer | null> {
  if (!px) return null;
  const art = await sourceArt(source, albumId, px, signal);
  if (art || !fallback) return art;
  const found = await fallback();
  return found && found.length <= MAX_ART_BYTES ? found : null;
}

async function sourceArt(
  source: ContentSource,
  albumId: string,
  px: number,
  signal?: AbortSignal,
): Promise<Buffer | null> {
  for (const quality of [85, 70, 55]) {
    try {
      const res = await source.fetchCover(albumId, undefined, px, { jpeg: true, quality, signal });
      const buf = await readBody(res, signal);
      if (buf[0] !== 0xff || buf[1] !== 0xd8) return null; // not a JPEG
      if (buf.length <= MAX_ART_BYTES) return buf;
    } catch (err) {
      if (signal?.aborted) throw err;
      return null;
    }
  }
  return null;
}

const retryable = (err: unknown) =>
  err instanceof Truncated ||
  (err instanceof NetError &&
    ['unreachable', 'timeout', 'server-error', 'bad-response'].includes(err.code));

async function stageOne(
  source: ContentSource,
  add: PlannedAdd,
  index: number,
  discTotal: number,
  cover: Buffer | null,
  opts: StageOptions,
): Promise<StagedTrack> {
  const { track, output } = add;
  const retries = opts.retries ?? 3;
  const delay =
    opts.delay ?? ((n: number) => new Promise<void>((r) => setTimeout(r, 1000 * 2 ** (n - 1))));
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt) await delay(attempt);
    opts.signal?.throwIfAborted();
    try {
      const res = await source.fetchAudio(
        track.id,
        { transcode: output.transcode, bitrate: output.bitrate },
        opts.signal,
      );
      let body = await readBody(res, opts.signal);
      if (output.codec === 'mp3') {
        const seconds = mp3Duration(body);
        if (seconds === null) throw new Truncated('not an MP3');
        if (
          source.exactDurations !== false &&
          track.durationMs > 0 &&
          Math.abs(seconds - track.durationMs / 1000) > DURATION_TOLERANCE_S
        ) {
          throw new Truncated(
            `duration ${seconds.toFixed(1)}s, expected ${(track.durationMs / 1000).toFixed(1)}s`,
          );
        }
        body = tagMp3(
          body,
          {
            title: track.name,
            artists: track.artists,
            album: track.album,
            albumArtist: track.albumArtist,
            trackNumber: track.trackNumber,
            discNumber: track.discNumber,
            discTotal: discTotal > 1 ? discTotal : undefined,
            year: track.year,
            genre: track.genres[0],
            cover: cover ?? undefined,
          },
          { v1: opts.preset.id3.v1 },
        );
      }
      const file = join(opts.dir, `${String(index).padStart(4, '0')}.${output.ext}`);
      await writeFile(file, body);
      return { add, file, size: body.length };
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      lastError = err;
      if (!retryable(err)) break;
    }
  }
  return {
    add,
    file: null,
    size: 0,
    error: lastError instanceof Error ? lastError.message : String(lastError),
  };
}

/**
 * Stage one album's adds (all the same `albumKey`), preserving order in the result. Songs without
 * an album only share a folder: each has its own cover.
 */
export async function stageAlbum(
  source: ContentSource,
  adds: PlannedAdd[],
  opts: StageOptions,
): Promise<StagedTrack[]> {
  await mkdir(opts.dir, { recursive: true });
  if (!adds.length) return [];
  const albumId = adds[0]!.track.albumId;
  const { artPx } = opts.preset;
  const albumCover = albumId
    ? await fetchAlbumArt(source, albumId, artPx, opts.signal, async () => {
        const mb = adds.find((a) => a.track.musicBrainz)?.track.musicBrainz;
        return (await opts.findCover?.(mb, artPx, 80, opts.signal)) ?? null;
      })
    : null;
  const coverOf = async ({ track }: PlannedAdd) =>
    !albumId && track.imageTag ? fetchAlbumArt(source, track.id, artPx, opts.signal) : albumCover;
  const discTotal = albumId ? Math.max(...adds.map((a) => a.track.discNumber ?? 1)) : 1;
  const results = new Array<StagedTrack>(adds.length);
  let next = 0;
  const worker = async () => {
    while (next < adds.length) {
      const i = next++;
      const cover = await coverOf(adds[i]!);
      results[i] = await stageOne(source, adds[i]!, i, discTotal, cover, opts);
      opts.onTrackStaged?.(results[i]!);
    }
  };
  try {
    await Promise.all([worker(), worker()]);
  } finally {
    if (albumId) await source.release?.(albumId).catch(() => undefined);
  }
  return results;
}
