import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MusicBrainzIds } from '@shared/schemas/common';
import type { ContentSource } from '../sources/contentSource';
import { NetError, toNetError } from '../net/errors';
import { readAll } from '../net/body';
import { unlessAborted } from '../net/idle';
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
  code?: NetError['code'];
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
  /** Song bytes as they arrive. */
  onBytes?: (bytes: number) => void;
}

const MAX_ART_BYTES = 150 * 1024;
const DURATION_TOLERANCE_S = 2;

class Truncated extends Error {}

async function readBody(
  res: Response,
  signal?: AbortSignal,
  onBytes?: (bytes: number) => void,
): Promise<Buffer> {
  const buf = await readAll(res, onBytes).catch((err: unknown) => {
    // A connection that drops half way is a network error, worth another try.
    throw signal?.aborted ? err : toNetError(err);
  });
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

/** Errors that mean the server won't serve the next song either. */
const serverGone = (err: unknown): err is NetError =>
  err instanceof NetError && ['unreachable', 'timeout', 'unauthorized'].includes(err.code);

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
  lost: () => boolean,
): Promise<StagedTrack | { lost: NetError }> {
  const { track, output } = add;
  let retries = opts.retries ?? 3;
  const delay =
    opts.delay ?? ((n: number) => new Promise<void>((r) => setTimeout(r, 1000 * 2 ** (n - 1))));
  let lastError: unknown;
  let timeouts = 0;
  let refusedBytes: number | undefined;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt) await unlessAborted(delay(attempt), opts.signal);
    opts.signal?.throwIfAborted();
    // A source that counts its own download does so before it answers.
    let counted = false;
    const onBytes =
      opts.onBytes &&
      ((bytes: number) => {
        counted = true;
        opts.onBytes!(bytes);
      });
    try {
      let body = await unlessAborted(
        source
          .fetchAudio(
            track.id,
            { transcode: output.transcode, bitrate: output.bitrate, onBytes },
            opts.signal,
          )
          .then((res) => readBody(res, opts.signal, counted ? undefined : opts.onBytes)),
        opts.signal,
      );
      if (output.codec === 'mp3') {
        const seconds = mp3Duration(body);
        if (seconds === null) throw new Truncated('not an MP3');
        // A whole original can't be a broken download, whatever length the server states. The
        // stated size may be old too (a file just replaced), so either one will do.
        const whole = !output.transcode && body.length === track.file.sizeBytes;
        if (
          !whole &&
          source.exactDurations !== false &&
          track.durationMs > 0 &&
          Math.abs(seconds - track.durationMs / 1000) > DURATION_TOLERANCE_S
        ) {
          // Converting twice to the same size isn't a download breaking off either. It is still
          // refused: a converter that stops early looks just like this.
          if (output.transcode && body.length === refusedBytes) retries = attempt;
          refusedBytes = body.length;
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
      if (!retryable(err) || lost()) break;
      // Each timeout already cost a long wait.
      if (err instanceof NetError && err.code === 'timeout' && ++timeouts > 1) break;
    }
  }
  if (serverGone(lastError)) return { lost: lastError };
  return {
    add,
    file: null,
    size: 0,
    error: lastError instanceof Error ? lastError.message : String(lastError),
    code: lastError instanceof NetError ? lastError.code : undefined,
  };
}

export interface StagedAlbum {
  /** What was fetched or failed, in order. Songs the server never gave are in neither. */
  staged: StagedTrack[];
  /** The server stopped answering: no more songs were started. */
  lost?: NetError;
}

/**
 * Stage one album's adds (all the same `albumKey`), preserving order in the result. Songs without
 * an album only share a folder: each has its own cover.
 */
export async function stageAlbum(
  source: ContentSource,
  adds: PlannedAdd[],
  opts: StageOptions,
): Promise<StagedAlbum> {
  await mkdir(opts.dir, { recursive: true });
  if (!adds.length) return { staged: [] };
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
  let lost: NetError | undefined;
  const worker = async () => {
    while (next < adds.length && !lost) {
      const i = next++;
      const cover = await coverOf(adds[i]!);
      const got = await stageOne(source, adds[i]!, i, discTotal, cover, opts, () => !!lost);
      if ('lost' in got) {
        lost ??= got.lost;
        continue;
      }
      results[i] = got;
      opts.onTrackStaged?.(got);
    }
  };
  try {
    await Promise.all([worker(), worker()]);
  } finally {
    if (albumId) await source.release?.(albumId).catch(() => undefined);
  }
  return { staged: results.filter(Boolean), lost };
}
