import type { Track } from '@shared/library';
import type { PlayerPreset } from './presets';

/** What ends up on the card for one track (PLAN §5.3). */
export interface OutputDecision {
  transcode: boolean;
  codec: 'mp3' | 'aac';
  ext: 'mp3' | 'm4a';
  /** Target bitrate when transcoding; the source bitrate (if known) when copying. */
  bitrate?: number;
}

/** Plenty for speech, and hours of it still fit on a small card. */
export const BOOK_BITRATE = 128_000;

const MP3_CONTAINERS = new Set(['mp3', 'mpeg']);
const AAC_CONTAINERS = new Set(['m4a', 'mp4', 'aac', 'm4b']);
/** CBR/VBR headers report slightly over nominal (e.g. 320 kbps VBR peaks); allow a little slack. */
const BITRATE_SLACK = 8_000;

/** `maxTranscode` is the source's cap (`ContentSource.maxTranscodeBitrate`). */
export function decideOutput(
  track: Track,
  p: PlayerPreset,
  targetBitrate: number,
  maxTranscode = 320_000,
): OutputDecision {
  const f = track.file;
  const container = f.container.toLowerCase().split(',')[0]!.trim();
  const codec = (f.codec ?? '').toLowerCase();
  const transcode: OutputDecision = {
    transcode: true,
    codec: 'mp3',
    ext: 'mp3',
    bitrate: Math.min(targetBitrate, maxTranscode, track.book ? BOOK_BITRATE : Infinity),
  };
  if (!f.sizeBytes) return transcode;
  const okRate = f.sampleRate === undefined || f.sampleRate <= 48_000;

  const isMp3 = codec === 'mp3' || (!codec && MP3_CONTAINERS.has(container));
  if (isMp3) {
    const okBitrate =
      f.bitrate === undefined || f.bitrate <= Math.max(targetBitrate, 320_000) + BITRATE_SLACK;
    return okRate && okBitrate
      ? { transcode: false, codec: 'mp3', ext: 'mp3', bitrate: f.bitrate }
      : transcode;
  }
  const isAac = codec === 'aac' || (!codec && AAC_CONTAINERS.has(container));
  if (isAac && p.copyAac && okRate)
    return { transcode: false, codec: 'aac', ext: 'm4a', bitrate: f.bitrate };
  return transcode;
}
