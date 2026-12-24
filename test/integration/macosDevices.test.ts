import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MacDeviceProvider } from '../../src/main/devices/adapters/macos';
import { classifyVolume } from '../../src/main/devices/safety';

const suite = process.platform === 'darwin' ? describe : describe.skip;

suite('MacDeviceProvider with a real FAT32 disk image (integration)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'macdev-'));
  const image = join(dir, 'card.dmg');
  const label = `TLTEST${process.pid % 10000}`;
  let attachedDisk: string | null = null;

  beforeAll(() => {
    execFileSync(
      'hdiutil',
      [
        'create',
        '-quiet',
        '-size',
        '64m',
        '-fs',
        'MS-DOS FAT32',
        '-volname',
        label,
        '-layout',
        'MBRSPUD',
        image,
      ],
      {
        stdio: 'ignore',
      },
    );
    const out = execFileSync('hdiutil', ['attach', '-nobrowse', image], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    attachedDisk = /\/dev\/(disk\d+)\s/.exec(out)?.[1] ?? null;
  });

  afterAll(() => {
    if (attachedDisk) {
      try {
        execFileSync('diskutil', ['eject', attachedDisk], { stdio: 'ignore' });
      } catch {
        /* already ejected by the test */
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists the image as a FAT volume, eligible only when disk images are allowed, and ejects it', async () => {
    const p = new MacDeviceProvider();
    const vol = (await p.list()).find((v) => v.label === label);
    expect(vol).toBeDefined();
    expect(vol).toMatchObject({
      fsType: 'vfat',
      virtual: true,
      removable: true,
      hostsSystem: false,
      wholeDisk: attachedDisk,
    });
    const ctx = {
      maxEligibleBytes: 256 * 1024 ** 3,
      trustedVolumeIds: [],
      appPaths: [process.cwd()],
      allowVirtual: false,
      holdsMusic: () => 'no' as const,
    };
    expect(classifyVolume(vol!, ctx).reasons).toEqual(['virtual']);
    expect(classifyVolume(vol!, { ...ctx, allowVirtual: true }).eligible).toBe(true);

    // Nothing on the internal disk is ever eligible. (A real card may be plugged in: fine.)
    for (const v of await p.list()) {
      if (!v.virtual && (!v.removable || v.hostsSystem))
        expect(classifyVolume(v, { ...ctx, allowVirtual: true }).eligible).toBe(false);
    }

    // Closed and opened again where it was, with what is on it.
    const song = join(vol!.mountPoint!, 'song.mp3');
    writeFileSync(song, 'music');
    await p.remount(vol!);
    expect((await p.list()).find((v) => v.label === label)?.mountPoint).toBe(vol!.mountPoint);
    expect(readFileSync(song, 'utf8')).toBe('music');

    await p.eject(vol!);
    expect((await p.list()).find((v) => v.label === label)).toBeUndefined();
    attachedDisk = null;
  });
});
