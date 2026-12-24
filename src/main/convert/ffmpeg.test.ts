import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FfmpegConverter } from './ffmpeg';

const base = mkdtempSync(join(tmpdir(), 'tl-ffmpeg-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** Stands in for ffmpeg: answers `-version`, then does `script`. */
function fake(name: string, script: string): string {
  const bin = join(base, name);
  writeFileSync(bin, `#!/bin/sh\n[ "$2" = -version ] && exit 0\n${script}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

describe.skipIf(process.platform === 'win32')('a converter that goes quiet', () => {
  it('is stopped', async () => {
    const converter = new FfmpegConverter([fake('stuck', 'printf x; exec sleep 20')], 500);
    await expect(converter.toMp3('song')).rejects.toMatchObject({ code: 'timeout' });
  });

  it('is left alone while it keeps producing', async () => {
    const slow = fake('slow', 'for i in 1 2 3 4 5 6; do printf x; sleep 0.2; done');
    expect((await new FfmpegConverter([slow], 800).toMp3('song')).toString()).toBe('xxxxxx');
  });
});
