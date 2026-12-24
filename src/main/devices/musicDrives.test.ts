import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MusicDrives, type FolderRef, type MusicDrivesDeps } from './musicDrives';
import type { VolumeInfo } from './types';

let base: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'music-')));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const vol = (mountPoint: string, over: Partial<VolumeInfo> = {}) =>
  ({ id: mountPoint, mountPoint, hostsSystem: false, ...over }) as VolumeInfo;

const dir = async (rel: string, file = true) => {
  const path = join(base, rel);
  await mkdir(path, { recursive: true });
  if (file) await writeFile(join(path, 'a.mp3'), 'x');
  return path;
};

/** A MusicDrives over a list that `remember` writes back into, on a clock the test moves. */
function setup(sources: FolderRef[], over: Partial<MusicDrivesDeps> = {}) {
  const clock = { t: 0 };
  const saved: (string | null)[] = [];
  const music = new MusicDrives({
    sources: () => sources.map((s) => ({ ...s })),
    remember: async (source, onVolume) => {
      saved.push(onVolume);
      for (const s of sources) if (s.id === source.id) s.onVolume = onVolume;
    },
    now: () => clock.t,
    ...over,
  });
  return { music, clock, saved };
}

const answer = async (music: MusicDrives, v: VolumeInfo) => (await music.check([v]))(v);
const folder = (path: string, onVolume?: string | null): FolderRef => ({ id: 's', path, onVolume });

describe('which volumes hold the music', () => {
  it('source at the drive root, in a subfolder, or reached through a symlink', async () => {
    const drive = await dir('drive');
    const sub = await dir('drive/Family');
    await symlink(sub, join(base, 'link'));
    for (const path of [drive, sub, join(base, 'link')])
      expect(await answer(setup([folder(path)]).music, vol(drive))).toBe('yes');
  });

  it('a drive inside the source folder', async () => {
    const drive = await dir('all/drive');
    expect(await answer(setup([folder(join(base, 'all'))]).music, vol(drive))).toBe('yes');
  });

  it('a different case or unicode spelling of the same folder', async () => {
    const drive = join(base, 'Musik-Caf\u00e9');
    const spelled = join(base, 'musik-cafe\u0301', 'Family');
    expect(await answer(setup([folder(spelled)]).music, vol(drive))).toBe('yes');
  });

  it('a sibling folder is not the music', async () => {
    const drive = await dir('card');
    const s = setup([folder(await dir('card2'))]);
    expect(await answer(s.music, vol(drive))).toBe('no');
  });

  it('no folder sources: nothing is held', async () => {
    expect(await answer(setup([]).music, vol(base))).toBe('no');
  });

  it('unreachable and never worked out: unknown for every volume', async () => {
    const s = setup([folder(join(base, 'gone'))]);
    expect(await answer(s.music, vol(await dir('card')))).toBe('unknown');
    expect(await answer(s.music, vol(await dir('other'), { volumeUuid: 'U' }))).toBe('unknown');
  });

  it('unreachable but the written path is on the volume: yes', async () => {
    const drive = await dir('drive');
    expect(await answer(setup([folder(join(drive, 'gone'))]).music, vol(drive))).toBe('yes');
  });

  it('unreachable with a remembered answer', async () => {
    const gone = join(base, 'gone');
    const drive = await dir('card');
    const internal = setup([folder(gone, null)]);
    expect(await answer(internal.music, vol(drive, { volumeUuid: 'U' }))).toBe('no');
    const onDrive = setup([folder(gone, 'U')]);
    expect(await answer(onDrive.music, vol(drive, { volumeUuid: 'U' }))).toBe('yes');
    expect(await answer(onDrive.music, vol(drive, { volumeUuid: 'V' }))).toBe('no');
  });

  it('any yes beats unknown, unknown beats no', async () => {
    const drive = await dir('drive');
    const known = { id: 'k', path: join(base, 'gone'), onVolume: null };
    const never = { id: 'n', path: join(base, 'gone2') };
    const here = { id: 'h', path: join(drive, 'x') };
    expect(await answer(setup([known, never]).music, vol(drive))).toBe('unknown');
    expect(await answer(setup([known, never, here]).music, vol(drive))).toBe('yes');
  });

  it('an empty mount point counts as unreachable', async () => {
    const s = setup([folder(await dir('empty', false))]);
    expect(await answer(s.music, vol(await dir('card')))).toBe('unknown');
  });

  it('records the volume the source is on, at once', async () => {
    const drive = await dir('drive');
    const sources = [folder(await dir('drive/Family'))];
    const s = setup(sources);
    await s.music.check([vol(base), vol(drive, { volumeUuid: 'U' })]);
    expect(s.saved).toEqual(['U']);
  });

  it('records nothing for a volume without an ID, or while unreachable', async () => {
    const drive = await dir('drive');
    const s = setup([folder(drive)]);
    await s.music.check([vol(drive)]);
    s.clock.t = 60_000;
    await s.music.check([vol(drive)]);
    const away = setup([folder(join(base, 'gone'), 'U')]);
    await away.music.check([vol(drive)]);
    expect([...s.saved, ...away.saved]).toEqual([]);
  });

  it('records "on no volume" only after two checks 2 s apart agree', async () => {
    const card = await dir('card');
    const s = setup([folder(await dir('music'))]);
    // The system volume is never a card, so music there counts as on no volume.
    const volumes = [vol(base, { hostsSystem: true, volumeUuid: 'SYS' }), vol(card)];
    await s.music.check(volumes);
    s.clock.t = 1999;
    await s.music.fresh(volumes[1]!, volumes);
    expect(s.saved).toEqual([]);
    s.clock.t = 2000;
    await s.music.check(volumes);
    expect(s.saved).toEqual([null]);
  });

  it('a volume skipped for one check does not forget where the music is', async () => {
    const drive = await dir('drive');
    const onDrive = vol(drive, { volumeUuid: 'U' });
    const s = setup([folder(drive, 'U')]);
    await s.music.check([]);
    s.clock.t = 500;
    await s.music.check([onDrive]);
    s.clock.t = 3000;
    await s.music.check([]);
    expect(s.saved).toEqual([]);
  });

  it('keeps the remembered volume when a leftover folder sits at the old mount point', async () => {
    // The drive is unplugged, but `drive` stayed behind as a plain folder with something in it.
    const sources = [folder(await dir('drive/Family'), 'U')];
    const s = setup(sources);
    const volumes = [vol(base, { hostsSystem: true, volumeUuid: 'SYS' })];
    await s.music.check(volumes);
    s.clock.t = 5000;
    await s.music.fresh(volumes[0]!, volumes);
    expect(s.saved).toEqual([]);
    const back = vol(await dir('drive 1'), { volumeUuid: 'U' });
    expect(await s.music.fresh(back, [...volumes, back])).toBe('yes');
  });

  it('answers in time when a check never returns, with only one in flight', async () => {
    let started = 0;
    const s = setup([folder(join(base, 'nas'), null)], {
      reach: () => {
        started++;
        return new Promise(() => undefined);
      },
      timeoutMs: 20,
    });
    const card = vol(await dir('card'));
    const [a, b] = await Promise.all([answer(s.music, card), s.music.fresh(card, [card])]);
    expect([a, b]).toEqual(['no', 'no']);
    s.clock.t = 60_000;
    expect(await answer(s.music, card)).toBe('no');
    expect(started).toBe(1);
  });

  it('looks again when the volumes change, and retries an unreachable source', async () => {
    let looks = 0;
    let real: string | null = null;
    const s = setup([folder(join(base, 'nas'), null)], {
      reach: async () => {
        looks++;
        return real;
      },
    });
    const card = vol(await dir('card'));
    await answer(s.music, card);
    s.clock.t = 9000;
    await answer(s.music, card);
    expect(looks).toBe(1);
    real = card.mountPoint; // now it can be reached, and turns out to be on the card
    s.clock.t = 10_000;
    expect(await answer(s.music, card)).toBe('yes');
    await answer(s.music, vol(await dir('second')));
    expect(looks).toBe(3);
  });
});
