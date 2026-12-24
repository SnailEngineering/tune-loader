import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { atomicWriteJson, bakPath, readJsonWithFallback, tmpPath } from './atomicJson';

const Doc = z.object({ v: z.number() });
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'atomic-'));
  file = join(dir, 'doc.json');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('atomicWriteJson', () => {
  it('writes, then keeps the previous version as .bak', async () => {
    await atomicWriteJson(file, { v: 1 });
    await atomicWriteJson(file, { v: 2 });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ v: 2 });
    expect(JSON.parse(await readFile(bakPath(file), 'utf8'))).toEqual({ v: 1 });
  });

  it('writes to the same file take turns, and a failed one does not block the next', async () => {
    const crash = { beforeRename: () => Promise.reject(new Error('power cut')) };
    const results = await Promise.allSettled([
      atomicWriteJson(file, { v: 1 }),
      atomicWriteJson(file, { v: 2 }, crash),
      atomicWriteJson(file, { v: 3 }),
      atomicWriteJson(file, { v: 4 }),
    ]);
    expect(results.map((r) => r.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
      'fulfilled',
    ]);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ v: 4 });
  });

  it('a crash before rename leaves the old primary intact', async () => {
    await atomicWriteJson(file, { v: 1 });
    await expect(
      atomicWriteJson(
        file,
        { v: 2 },
        { beforeRename: () => Promise.reject(new Error('power cut')) },
      ),
    ).rejects.toThrow('power cut');
    const read = await readJsonWithFallback(file, Doc.parse);
    expect(read).toEqual({ value: { v: 1 }, from: 'primary' });
  });
});

describe('readJsonWithFallback', () => {
  it('returns null when nothing exists', async () => {
    expect(await readJsonWithFallback(file, Doc.parse)).toBeNull();
  });

  it('falls back to .bak when the primary is corrupt', async () => {
    await writeFile(file, '{"v": 3', 'utf8');
    await writeFile(bakPath(file), '{"v": 2}', 'utf8');
    expect(await readJsonWithFallback(file, Doc.parse)).toEqual({
      value: { v: 2 },
      from: 'backup',
    });
  });

  it('falls back to .bak when the primary fails validation', async () => {
    await writeFile(file, '{"v": "three"}', 'utf8');
    await writeFile(bakPath(file), '{"v": 2}', 'utf8');
    expect((await readJsonWithFallback(file, Doc.parse))?.from).toBe('backup');
  });

  it('uses a complete .tmp when it is the only copy (crash after tmp, first write)', async () => {
    await writeFile(tmpPath(file), '{"v": 1}', 'utf8');
    expect(await readJsonWithFallback(file, Doc.parse)).toEqual({ value: { v: 1 }, from: 'tmp' });
  });

  it('ignores a truncated .tmp', async () => {
    await writeFile(tmpPath(file), '{"v": ', 'utf8');
    expect(await readJsonWithFallback(file, Doc.parse)).toBeNull();
  });
});
