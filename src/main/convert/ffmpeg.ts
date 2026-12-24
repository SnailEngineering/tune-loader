import { execFile, spawn } from 'node:child_process';
import { delimiter, join } from 'node:path';
import { NetError } from '../net/errors';

/**
 * Local conversion to MP3 with ffmpeg, for sources that only hand out original files
 * (docs/SOURCES.md). ffmpeg runs as a separate process: Mac and Windows builds ship one, Linux
 * uses the system package.
 */

export interface AudioConverter {
  available(): Promise<boolean>;
  /** Convert a local audio file to stereo 44.1 kHz CBR MP3 without tags. */
  toMp3(input: string, opts: ConvertOptions): Promise<Buffer>;
}

export interface ConvertOptions {
  bitrate?: number;
  signal?: AbortSignal;
  /** Only this stretch, in seconds. */
  cut?: { start: number; end: number };
}

const CBR = [320, 256, 224, 192, 160, 128, 112, 96, 80, 64];

export function cbrKbps(bitrate: number | undefined): number {
  const wanted = (bitrate ?? 320_000) / 1000;
  return CBR.find((k) => k <= wanted) ?? 64;
}

/** Where to look, best first: override, the one we ship, PATH, usual Mac package managers. */
export function ffmpegCandidates(opts: {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  resourcesPath?: string;
}): string[] {
  const exe = opts.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const path = opts.env['PATH'] ?? opts.env['Path'] ?? '';
  return [
    opts.env['TUNE_LOADER_FFMPEG'],
    opts.resourcesPath && join(opts.resourcesPath, 'ffmpeg', exe),
    ...path
      .split(delimiter)
      .filter(Boolean)
      .map((d) => join(d, exe)),
    // Apps started from Finder don't get the shell's PATH.
    ...(opts.platform === 'darwin' ? ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'] : []),
  ].filter((p): p is string => !!p);
}

const works = (bin: string) =>
  new Promise<boolean>((resolve) => {
    execFile(bin, ['-hide_banner', '-version'], { timeout: 10_000, windowsHide: true }, (err) =>
      resolve(!err),
    );
  });

export class FfmpegConverter implements AudioConverter {
  private found: string | null = null;

  constructor(
    private readonly candidates: string[],
    /** A file on a network folder that stops coming would leave it waiting for ever. */
    private readonly silenceMs = 60_000,
  ) {}

  /** The first candidate that runs. A miss isn't remembered: it may be installed later. */
  private async binary(): Promise<string | null> {
    if (this.found) return this.found;
    for (const c of this.candidates) if (await works(c)) return (this.found = c);
    return null;
  }

  async available(): Promise<boolean> {
    return (await this.binary()) !== null;
  }

  async toMp3(input: string, opts: ConvertOptions = {}): Promise<Buffer> {
    const bin = await this.binary();
    if (!bin) throw new NetError('no-converter', 'ffmpeg is not installed');
    opts.signal?.throwIfAborted();
    const args = [
      ...['-hide_banner', '-nostdin', '-loglevel', 'error'],
      ...(opts.cut
        ? ['-ss', String(opts.cut.start), '-t', String(opts.cut.end - opts.cut.start)]
        : []),
      // Only ever read this one local file, whatever is inside it.
      ...['-protocol_whitelist', 'file,pipe', '-i', `file:${input}`],
      ...['-map', '0:a:0', '-vn', '-map_metadata', '-1'],
      ...['-ac', '2', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', `${cbrKbps(opts.bitrate)}k`],
      ...['-write_xing', '0', '-id3v2_version', '0', '-f', 'mp3', 'pipe:1'],
    ];
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        signal: opts.signal,
        windowsHide: true,
      });
      const out: Buffer[] = [];
      let err = '';
      let stuck = false;
      const watchdog = setTimeout(() => {
        stuck = true;
        child.kill('SIGKILL');
      }, this.silenceMs);
      child.stdout.on('data', (d: Buffer) => {
        out.push(d);
        watchdog.refresh();
      });
      child.stderr.on('data', (d: Buffer) => {
        err = (err + d.toString('utf8')).slice(-500);
      });
      child.on('error', (e) => {
        clearTimeout(watchdog);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(watchdog);
        const mp3 = Buffer.concat(out);
        if (stuck) reject(new NetError('timeout', 'Converting stopped half way'));
        else if (code === 0 && mp3.length) resolve(mp3);
        else reject(new NetError('convert-failed', `could not convert: ${err.trim() || code}`));
      });
    });
  }
}
