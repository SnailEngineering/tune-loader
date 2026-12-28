import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { atomicWriteJson, bakPath, readJson, readJsonWithFallback, tmpPath } from './atomicJson';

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

describe('readJson', () => {
  const state = async () => (await readJson(file, Doc.parse)).state;

  it('tells a missing file from one it cannot read', async () => {
    expect(await state()).toBe('missing');
    await writeFile(tmpPath(file), '{"v": '); // the very first write, cut short
    expect(await state()).toBe('missing');
    await writeFile(file, '');
    expect(await state()).toBe('unreadable');
    await writeFile(bakPath(file), '{"v": 1}');
    expect(await state()).toBe('ok');
    await rm(file);
    await writeFile(bakPath(file), '{');
    expect(await state()).toBe('unreadable');
  });
});

describe('keepUnreadable', () => {
  const save = (v: number) => atomicWriteJson(file, { v }, { keepUnreadable: Doc.parse });
  const kept = async () => (await readdir(dir)).filter((n) => n.includes('unreadable')).sort();
  const text = (name: string) => readFile(join(dir, name), 'utf8');
  afterEach(() => {
    vi.useRealTimers();
  });

  it('puts an unreadable file and backup by, once', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-28T10:15:30Z'), toFake: ['Date'] });
    await writeFile(file, 'precious');
    await writeFile(bakPath(file), 'older');
    await save(1);
    await save(2);
    expect(await kept()).toEqual([
      'doc.unreadable-2026-12-28T10-15-30.bak.json',
      'doc.unreadable-2026-12-28T10-15-30.json',
    ]);
    expect(await text('doc.unreadable-2026-12-28T10-15-30.json')).toBe('precious');
    expect(await text('doc.unreadable-2026-12-28T10-15-30.bak.json')).toBe('older');
    expect(await text('doc.json')).toContain('2');
    expect(await text('doc.json.bak')).toContain('1');
  });

  it('never replaces a good backup with a broken file', async () => {
    await save(1);
    await save(2);
    await writeFile(file, '{"v": 2');
    await atomicWriteJson(file, { v: 3 }, { keepUnreadable: Doc.parse });
    expect(await text('doc.json.bak')).toContain('1');
    expect(await kept()).toHaveLength(1);
  });

  it('keeps no more than the last three', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (let day = 1; day <= 5; day++) {
      vi.setSystemTime(new Date(`2026-12-0${day}T00:00:00Z`));
      await writeFile(file, `broken ${day}`);
      await save(day);
    }
    expect(await Promise.all((await kept()).map(text))).toEqual([
      'broken 3',
      'broken 4',
      'broken 5',
    ]);
  });

  it('writes nothing if the old file cannot be put by', async () => {
    // Root may read anything, and Windows has no such permissions.
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    await writeFile(file, 'precious');
    await chmod(file, 0o000);
    await expect(save(1)).rejects.toThrow('EACCES');
    await chmod(file, 0o600);
    expect(await text('doc.json')).toBe('precious');
    expect(await readdir(dir)).toEqual(['doc.json']);
  });
});
