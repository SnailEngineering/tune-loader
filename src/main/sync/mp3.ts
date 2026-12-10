/**
 * Minimal MP3 frame scanner (PLAN §5.6 truncation check): total duration from frame headers,
 * after skipping ID3v2 at the start and ID3v1/APE at the end. No dependencies.
 */

const BITRATES: Record<string, number[]> = {
  // [MPEG version][layer] → kbps by index (Layer III only; that's all we write or copy)
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
};
const SAMPLE_RATES: Record<number, number[]> = {
  1: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  25: [11025, 12000, 8000],
};

export function id3v2Size(buf: Uint8Array): number {
  if (buf.length < 10 || buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return 0;
  const size =
    ((buf[6]! & 0x7f) << 21) |
    ((buf[7]! & 0x7f) << 14) |
    ((buf[8]! & 0x7f) << 7) |
    (buf[9]! & 0x7f);
  const footer = buf[5]! & 0x10 ? 10 : 0;
  return 10 + size + footer;
}

interface Frame {
  length: number;
  samples: number;
  sampleRate: number;
}

function parseHeader(buf: Uint8Array, i: number): Frame | null {
  if (i + 4 > buf.length || buf[i] !== 0xff || (buf[i + 1]! & 0xe0) !== 0xe0) return null;
  const verBits = (buf[i + 1]! >> 3) & 0x03; // 0: 2.5, 2: 2, 3: 1
  const layerBits = (buf[i + 1]! >> 1) & 0x03; // 1: Layer III
  if (verBits === 1 || layerBits !== 1) return null;
  const version = verBits === 3 ? 1 : verBits === 2 ? 2 : 25;
  const brIdx = buf[i + 2]! >> 4;
  const srIdx = (buf[i + 2]! >> 2) & 0x03;
  const padding = (buf[i + 2]! >> 1) & 0x01;
  const kbps = BITRATES[version === 1 ? '1-3' : '2-3']![brIdx]!;
  const sampleRate = SAMPLE_RATES[version]![srIdx];
  if (!kbps || !sampleRate) return null;
  const samples = version === 1 ? 1152 : 576;
  const length = Math.floor(((samples / 8) * kbps * 1000) / sampleRate) + padding;
  return { length, samples, sampleRate };
}

/** Duration in seconds, or null if this doesn't look like an MP3. */
export function mp3Duration(buf: Uint8Array): number | null {
  let end = buf.length;
  if (end >= 128 && buf[end - 128] === 0x54 && buf[end - 127] === 0x41 && buf[end - 126] === 0x47)
    end -= 128;
  let i = id3v2Size(buf);
  let seconds = 0;
  let frames = 0;
  // Resync on garbage, but require two consecutive valid frames to start counting.
  while (i < end - 4) {
    const f = parseHeader(buf, i);
    if (!f || (frames === 0 && !parseHeader(buf, i + f.length) && i + f.length < end - 4)) {
      i++;
      continue;
    }
    if (i + f.length > end) break; // truncated last frame
    seconds += f.samples / f.sampleRate;
    frames++;
    i += f.length;
  }
  return frames ? seconds : null;
}
