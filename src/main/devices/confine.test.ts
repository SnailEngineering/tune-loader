import { chmod, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertInside, cardPath, ConfinementError, lookAt } from './confine';

let base: string;
let card: string;
let outside: string;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'confine-'));
  card = join(base, 'CARD');
  outside = join(base, 'outside');
  await mkdir(join(card, 'Music'), { recursive: true });
  await mkdir(outside);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('cardPath', () => {
  it('joins safe relative paths', () => {
    expect(cardPath('/Volumes/CARD', 'Music/A/B.mp3')).toBe(
      join('/Volumes/CARD', 'Music', 'A', 'B.mp3'),
    );
  });
  it.each([
    '',
    '/etc/passwd',
    '../x',
    'Music/../../x',
    'Music//x',
    'Music\\x',
    'C:/x',
    './x',
    'a\0b',
  ])('rejects %j', (p) => {
    expect(() => cardPath('/Volumes/CARD', p)).toThrow(ConfinementError);
  });
});

describe('assertInside', () => {
  const roots = () => [join(card, 'Music'), join(card, 'Playlists'), join(card, '.offline-syncer')];

  it('accepts files (existing or not) under an allowed root', async () => {
    await expect(
      assertInside(roots(), join(card, 'Music', 'A', 'new.mp3')),
    ).resolves.toBeUndefined();
  });

  it('rejects the root itself, siblings and traversal', async () => {
    await expect(assertInside(roots(), join(card, 'Music'))).rejects.toThrow(ConfinementError);
    await expect(assertInside(roots(), join(card, 'DCIM', 'x.jpg'))).rejects.toThrow(
      ConfinementError,
    );
    await expect(assertInside(roots(), join(card, 'Music', '..', 'x'))).rejects.toThrow(
      ConfinementError,
    );
    await expect(assertInside(roots(), join(card, 'Music2', 'x'))).rejects.toThrow(
      ConfinementError,
    );
  });

  it('rejects a symlink on the card that points outside', async () => {
    await symlink(outside, join(card, 'Music', 'evil'));
    await expect(assertInside(roots(), join(card, 'Music', 'evil', 'x.mp3'))).rejects.toThrow(
      /symlink/,
    );
  });
});

describe('lookAt', () => {
  it('is null only for what is surely not there', async () => {
    expect((await lookAt(card, join(card, 'Music')))?.isDirectory()).toBe(true);
    expect(await lookAt(card, join(card, 'Music/none.mp3'))).toBeNull();
    const away = join(base, 'away');
    await expect(lookAt(away, join(away, 'Music/a.mp3'))).rejects.toThrow('ENOENT');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'does not take a file it may not look at for a missing one',
    async () => {
      await chmod(join(card, 'Music'), 0);
      try {
        await expect(lookAt(card, join(card, 'Music/a.mp3'))).rejects.toThrow('EACCES');
      } finally {
        await chmod(join(card, 'Music'), 0o755);
      }
    },
  );
});
