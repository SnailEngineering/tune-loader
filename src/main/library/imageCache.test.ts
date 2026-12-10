import { mkdtemp, readdir, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coverUrl } from '@shared/ipc';
import { ImageCache, parseCoverUrl } from './imageCache';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'img-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('ImageCache', () => {
  it('stores and returns images with their type, ignores non-images', async () => {
    const c = new ImageCache(dir);
    const k = c.key('abc', 't1', 300);
    expect(await c.get(k)).toBeNull();
    await c.put(k, Buffer.from('jpegbytes'), 'image/jpeg');
    expect(await c.get(k)).toEqual({ bytes: Buffer.from('jpegbytes'), contentType: 'image/jpeg' });
    await c.put(c.key('x', 't', 300), Buffer.from('<html>'), 'text/html');
    expect(await readdir(dir)).toHaveLength(1);
  });

  it('prunes least recently used first', async () => {
    const c = new ImageCache(dir, 25);
    for (const [i, age] of [
      ['old', 3000],
      ['mid', 2000],
      ['new', 1000],
    ] as const) {
      await c.put(i, Buffer.alloc(10), 'image/png');
      const t = new Date(Date.now() - age * 1000);
      await utimes(join(dir, `${i}.png`), t, t);
    }
    expect(await c.prune()).toEqual({ removed: 1, bytes: 20 });
    expect((await readdir(dir)).sort()).toEqual(['mid.png', 'new.png']);
  });
});

describe('parseCoverUrl', () => {
  it('round-trips coverUrl and buckets sizes', () => {
    expect(parseCoverUrl(coverUrl('abc123', 'tag9', 250))).toEqual({
      itemId: 'abc123',
      tag: 'tag9',
      size: 300,
    });
    expect(parseCoverUrl(coverUrl('abc123', undefined, 5000))).toEqual({
      itemId: 'abc123',
      tag: undefined,
      size: 800,
    });
  });
  it('rejects anything odd', () => {
    expect(parseCoverUrl('jfimg://cover/..%2F..%2Fetc')).toBeNull();
    expect(parseCoverUrl('https://cover/abc')).toBeNull();
    expect(parseCoverUrl('jfimg://other/abc')).toBeNull();
    expect(parseCoverUrl(coverUrl('abc', 'bad tag!'))?.tag).toBeUndefined();
  });
});
