import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseMounts, volumesFromLsblk } from './adapters/linux';
import { mountedUnderVolumes, volumeFromInfo } from './adapters/macos';
import { volumesFromWindows } from './adapters/windows';
import { FakeDeviceProvider } from './adapters/fake';
import { classifyVolume, isInside, type SafetyContext } from './safety';
import type { VolumeInfo } from './types';

const fx = (name: string) =>
  JSON.parse(readFileSync(join('test/fixtures/devices/macos', name), 'utf8'));

const ctx: SafetyContext = {
  maxEligibleBytes: 256 * 1024 ** 3,
  trustedVolumeIds: [],
  appPaths: ['/Applications/Tune Loader.app', '/Users/me/Library/Application Support/Tune Loader'],
  allowVirtual: false,
  holdsMusic: () => 'no',
};

const card = (over: Partial<VolumeInfo> = {}): VolumeInfo => ({
  id: 'UUID-1',
  devicePath: '/dev/disk4s1',
  wholeDisk: 'disk4',
  mountPoint: '/Volumes/CARD',
  label: 'CARD',
  fsType: 'vfat',
  sizeBytes: 32 * 1024 ** 3,
  removable: true,
  internal: false,
  virtual: false,
  writable: true,
  bus: 'USB',
  hostsSystem: false,
  ...over,
});

describe('macOS diskutil parsing', () => {
  it('finds volumes mounted under /Volumes', () => {
    const mounted = mountedUnderVolumes(fx('list-with-fat-image.json'));
    expect(mounted).toContainEqual({
      deviceIdentifier: 'disk44s1',
      wholeDisk: 'disk44',
      mountPoint: '/Volumes/TESTCARD',
    });
    expect(mounted.map((m) => m.mountPoint)).toContain('/Volumes/Recovery');
  });

  it('normalizes a FAT32 disk image', () => {
    const v = volumeFromInfo(
      fx('info-fat32-image-partition.json'),
      fx('info-fat32-image-whole.json'),
    );
    expect(v).toMatchObject({
      devicePath: '/dev/disk44s1',
      wholeDisk: 'disk44',
      mountPoint: '/Volumes/TESTCARD',
      label: 'TESTCARD',
      fsType: 'vfat',
      removable: true,
      virtual: true,
      writable: true,
      hostsSystem: false,
    });
    expect(v.id).toMatch(/^[0-9A-F-]{36}$/);
    expect(classifyVolume(v, ctx)).toEqual({ eligible: false, reasons: ['virtual'] });
    expect(classifyVolume(v, { ...ctx, allowVirtual: true }).eligible).toBe(true);
  });

  it('rejects the internal system disk and root volume', () => {
    const disk0 = volumeFromInfo(fx('info-internal-disk0.json'), null);
    expect(classifyVolume(disk0, ctx).eligible).toBe(false);
    const root = volumeFromInfo(fx('info-root-volume.json'), fx('info-internal-disk0.json'));
    const c = classifyVolume(root, ctx);
    expect(c.eligible).toBe(false);
    expect(c.reasons).toEqual(expect.arrayContaining(['system-volume', 'not-removable']));
  });

  it('accepts a USB card reader (synthetic, derived from the image fixture)', () => {
    const part = { ...fx('info-fat32-image-partition.json'), BusProtocol: 'USB' };
    const whole = {
      ...fx('info-fat32-image-whole.json'),
      BusProtocol: 'USB',
      VirtualOrPhysical: 'Physical',
    };
    expect(classifyVolume(volumeFromInfo(part, whole), ctx)).toEqual({
      eligible: true,
      reasons: [],
    });
  });

  it('accepts a built-in SD slot (Internal=true but RemovableMedia=true)', () => {
    const part = {
      ...fx('info-fat32-image-partition.json'),
      BusProtocol: 'Secure Digital',
      Internal: true,
    };
    const whole = {
      ...fx('info-fat32-image-whole.json'),
      BusProtocol: 'Secure Digital',
      VirtualOrPhysical: 'Physical',
    };
    const v = volumeFromInfo(part, whole);
    expect(v.internal).toBe(true);
    expect(classifyVolume(v, ctx).eligible).toBe(true);
  });
});

describe('Linux lsblk parsing', () => {
  const lx = (name: string) =>
    JSON.parse(readFileSync(join('test/fixtures/devices/linux', name), 'utf8'));
  const verdicts = (name: string, mounts?: Map<string, string[]>) =>
    Object.fromEntries(
      volumesFromLsblk(lx(name), mounts).map((v) => [v.devicePath, classifyVolume(v, ctx)]),
    );

  it('Ubuntu: accepts a USB reader card, rejects the NVMe EFI partition and snaps', () => {
    const vols = volumesFromLsblk(lx('ubuntu-usb-reader.json'));
    expect(vols.find((v) => v.devicePath === '/dev/sda1')).toMatchObject({
      id: '5E2A-1B3C',
      wholeDisk: '/dev/sda',
      mountPoint: '/media/me/KIDCARD',
      label: 'KIDCARD',
      fsType: 'vfat',
      removable: true,
      bus: 'usb',
      hostsSystem: false,
      writable: true,
    });
    const v = verdicts('ubuntu-usb-reader.json');
    expect(v['/dev/sda1']).toEqual({ eligible: true, reasons: [] });
    expect(v['/dev/nvme0n1p1']!.reasons).toEqual(
      expect.arrayContaining(['system-volume', 'not-removable']),
    );
    expect(v['/dev/nvme0n1p2']!.eligible).toBe(false);
    expect(v['/dev/loop0']!.eligible).toBe(false);
  });

  it('Pi: the OS card in mmcblk0 is never a target; an exFAT card in a USB reader is', () => {
    const v = verdicts('pi-usb-reader.json');
    expect(v['/dev/sda1']).toEqual({ eligible: true, reasons: [] });
    expect(v['/dev/mmcblk0p1']!.reasons).toContain('system-volume');
    expect(v['/dev/mmcblk0p2']!.reasons).toContain('system-volume');
  });

  it('Pi on Bullseye (old lsblk): string flags, single mountpoint, superfloppy and unmounted cards', () => {
    const v = verdicts('pi-bullseye-second-sd.json');
    expect(v['/dev/sda1']).toEqual({ eligible: true, reasons: [] });
    expect(v['/dev/sdb']).toEqual({ eligible: false, reasons: ['read-only'] });
    expect(v['/dev/sdc1']).toEqual({ eligible: false, reasons: ['not-mounted'] });
    expect(v['/dev/mmcblk0p1']!.reasons).toContain('system-volume');
    const sdb = volumesFromLsblk(lx('pi-bullseye-second-sd.json')).find(
      (x) => x.devicePath === '/dev/sdb',
    );
    expect(sdb).toMatchObject({ wholeDisk: '/dev/sdb', sizeBytes: 7948206080 });
  });

  it('a card mounted read-only is flagged even when the device is writable', () => {
    const mounts = parseMounts(
      '/dev/sda1 /media/pi/AVA exfat ro,nosuid,nodev,relatime 0 0\n' +
        '/dev/mmcblk0p2 / ext4 rw,noatime 0 0\n',
    );
    expect(verdicts('pi-usb-reader.json', mounts)['/dev/sda1']!.reasons).toEqual(['read-only']);
  });

  it('parseMounts decodes octal escapes in mount points', () => {
    const m = parseMounts('/dev/sda1 /media/me/MY\\040CARD vfat rw,uid=1000 0 0\n');
    expect(m.get('/media/me/MY CARD')).toEqual(['rw', 'uid=1000']);
  });
});

describe('Windows CIM parsing', () => {
  const win = (name: string) =>
    JSON.parse(readFileSync(join('test/fixtures/devices/windows', name), 'utf8'));
  const verdicts = (name: string) =>
    Object.fromEntries(
      volumesFromWindows(win(name)).map((v) => [v.devicePath, classifyVolume(v, ctx)]),
    );

  it('accepts DriveType 2 readers and USB readers reporting DriveType 3', () => {
    const vols = volumesFromWindows(win('laptop-mixed.json'));
    expect(vols.find((v) => v.devicePath === 'D:')).toMatchObject({
      id: '5E2A1B3C',
      wholeDisk: 'D:',
      mountPoint: 'D:\\',
      label: 'KIDCARD',
      fsType: 'vfat',
      removable: true,
      bus: 'USB',
      hostsSystem: false,
    });
    const v = verdicts('laptop-mixed.json');
    expect(v['D:']).toEqual({ eligible: true, reasons: [] });
    expect(v['E:']).toEqual({ eligible: true, reasons: [] });
  });

  it('rejects the system drive and its recovery partition, a big USB disk, and VHDs', () => {
    const v = verdicts('laptop-mixed.json');
    expect(v['C:']!.reasons).toEqual(expect.arrayContaining(['system-volume', 'not-removable']));
    expect(v['R:']!.reasons).toContain('system-volume');
    expect(v['F:']!.reasons).toEqual(expect.arrayContaining(['not-removable', 'too-big']));
    expect(v['V:']!.reasons).toContain('virtual');
  });

  it('skips optical drives, network shares and empty reader slots', () => {
    const letters = volumesFromWindows(win('laptop-mixed.json')).map((v) => v.devicePath);
    expect(letters).not.toContain('G:');
    expect(letters).not.toContain('H:');
    expect(letters).not.toContain('Z:');
  });

  it('handles a single-disk snapshot and a write-protected card', () => {
    expect(verdicts('single-locked-card.json')).toEqual({
      'E:': { eligible: false, reasons: ['read-only'] },
    });
    expect(volumesFromWindows({ SystemDrive: 'C:', Disks: null })).toEqual([]);
  });
});

describe('classifyVolume (PLAN §3.6)', () => {
  it.each<[string, Partial<VolumeInfo>, string]>([
    ['unmounted', { mountPoint: null }, 'not-mounted'],
    ['system', { hostsSystem: true }, 'system-volume'],
    ['fixed disk', { removable: false }, 'not-removable'],
    ['2 TB external', { sizeBytes: 2 * 1024 ** 4 }, 'too-big'],
    ['read-only', { writable: false }, 'read-only'],
    ['NTFS', { fsType: 'ntfs' }, 'unsupported-fs'],
    ['APFS', { fsType: 'apfs' }, 'unsupported-fs'],
    ['contains the app', { mountPoint: '/Applications' }, 'contains-app'],
  ])('rejects %s', (_label, over, reason) => {
    expect(classifyVolume(card(over), ctx).reasons).toContain(reason);
  });

  it('accepts FAT32 and exFAT cards', () => {
    expect(classifyVolume(card(), ctx).eligible).toBe(true);
    expect(classifyVolume(card({ fsType: 'exfat' }), ctx).eligible).toBe(true);
  });

  it('trust overrides removable/size/fs but never the system rule', () => {
    const trusted = { ...ctx, trustedVolumeIds: ['UUID-1'] };
    expect(
      classifyVolume(card({ removable: false, sizeBytes: 2 * 1024 ** 4, fsType: 'ntfs' }), trusted)
        .eligible,
    ).toBe(true);
    expect(classifyVolume(card({ hostsSystem: true }), trusted).reasons).toEqual(['system-volume']);
  });

  it('rejects a drive with the music library on it, even when trusted', () => {
    const trusted = { ...ctx, trustedVolumeIds: ['UUID-1'] };
    for (const [answer, reason] of [
      ['yes', 'holds-music'],
      ['unknown', 'music-unknown'],
    ] as const)
      expect(classifyVolume(card(), { ...trusted, holdsMusic: () => answer })).toEqual({
        eligible: false,
        reasons: [reason],
      });
  });

  it('isInside handles prefixes correctly', () => {
    expect(isInside('/Volumes/CARD', '/Volumes/CARD/Music')).toBe(true);
    expect(isInside('/Volumes/CARD', '/Volumes/CARD')).toBe(true);
    expect(isInside('/Volumes/CARD', '/Volumes/CARD2/x')).toBe(false);
    expect(isInside('/Volumes/CARD', '/Volumes/CARD/../other')).toBe(false);
  });
});

describe('FakeDeviceProvider', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'fakedev-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('lists existing dirs as removable FAT cards; removal and eject hide them', async () => {
    const a = join(root, 'card-a');
    const b = join(root, 'card-b');
    const p = FakeDeviceProvider.fromEnv(`${a}:${b}`, ':')!;
    expect(await p.list()).toEqual([]);
    await mkdir(a);
    const [v] = await p.list();
    expect(v).toMatchObject({ mountPoint: a, fsType: 'vfat', removable: true, label: 'CARD-A' });
    expect(classifyVolume(v!, ctx).eligible).toBe(true);
    await p.eject(v!);
    expect(await p.list()).toEqual([]);
    await rm(a, { recursive: true });
    await mkdir(a);
    expect(await p.list()).toHaveLength(1);
  });

  it('applies overrides from OFFLINE_SYNCER_FAKE_VOLUMES', async () => {
    const a = join(root, 'card-a');
    await mkdir(a);
    const over = JSON.stringify({ [a]: { volumeUuid: 'U', sizeBytes: 1e9, writable: false } });
    const [v] = await FakeDeviceProvider.fromEnv(a, ':', undefined, over)!.list();
    expect(v).toMatchObject({ volumeUuid: 'U', sizeBytes: 1e9, writable: false, fsType: 'vfat' });
  });
});
