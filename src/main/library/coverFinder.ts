import type { MusicBrainzIds } from '@shared/schemas/common';
import { okResponse, type FetchLike } from '../net/fetch';

/**
 * Cover art for albums whose source has none: the Cover Art Archive, looked up by the
 * MusicBrainz IDs that Picard writes into tags. Only that public album ID is sent. Albums
 * without IDs are left alone; guessing by name would put wrong covers on the card.
 */

/** Decode an image and return a baseline JPEG no bigger than `size` px, or null if it can't. */
export type ImageEncoder = (bytes: Buffer, size: number, quality: number) => Buffer | null;

const BASE = 'https://coverartarchive.org';
const TIMEOUT_MS = 15_000;

export const hasOnlineCover = (mb: MusicBrainzIds | undefined): boolean =>
  !!(mb?.album || mb?.releaseGroup);

export class CoverFinder {
  /** The last few originals (null = none exists), so retries at lower quality don't refetch. */
  private readonly recent = new Map<string, Buffer | null>();

  constructor(
    private readonly fetchImpl: FetchLike,
    private readonly encode: ImageEncoder,
  ) {}

  async find(
    mb: MusicBrainzIds | undefined,
    size: number,
    quality = 85,
    signal?: AbortSignal,
  ): Promise<Buffer | null> {
    const paths = [
      mb?.album && `release/${mb.album}`,
      mb?.releaseGroup && `release-group/${mb.releaseGroup}`,
    ].filter((p): p is string => !!p);
    for (const path of paths) {
      const original = await this.original(path, signal);
      const jpeg = original && this.encode(original, size, quality);
      if (jpeg) return jpeg;
    }
    return null;
  }

  private async original(path: string, signal?: AbortSignal): Promise<Buffer | null> {
    const hit = this.recent.get(path);
    if (hit !== undefined) return hit;
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    let bytes: Buffer | null = null;
    try {
      const res = await okResponse(this.fetchImpl, `${BASE}/${path}/front-500`, 'cover lookup', {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      bytes = Buffer.from(await res.arrayBuffer());
    } catch {
      signal?.throwIfAborted(); // no cover, or no internet: carry on without
    }
    this.recent.set(path, bytes);
    if (this.recent.size > 8) this.recent.delete(this.recent.keys().next().value!);
    return bytes;
  }
}
