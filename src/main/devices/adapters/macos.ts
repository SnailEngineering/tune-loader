import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EjectError, reopen, StillOpenError, type DeviceProvider, type VolumeInfo } from '../types';

const run = promisify(execFile);

/**
 * macOS adapter (PLAN §3.5): `diskutil list -plist` once per poll, then `diskutil info -plist`
 * for volumes mounted under /Volumes (cached per device + mount point). plist → JSON via
 * `plutil`, so no XML parsing and no native modules.
 */

type Plist = Record<string, unknown>;

async function plistJson(args: string[]): Promise<Plist> {
  const { stdout } = await run(
    '/bin/sh',
    ['-c', `diskutil ${args.map(shellQuote).join(' ')} | plutil -convert json -o - -`],
    {
      maxBuffer: 16 * 1024 * 1024,
      timeout: 15_000,
    },
  );
  return JSON.parse(stdout) as Plist;
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export interface MountedPartition {
  deviceIdentifier: string;
  wholeDisk: string;
  mountPoint: string;
}

/** Partitions (and whole-disk volumes) mounted under /Volumes, from `diskutil list -plist`. */
export function mountedUnderVolumes(list: Plist): MountedPartition[] {
  const out: MountedPartition[] = [];
  const disks = (list['AllDisksAndPartitions'] as Plist[] | undefined) ?? [];
  for (const disk of disks) {
    const whole = String(disk['DeviceIdentifier']);
    const candidates = [
      disk,
      ...((disk['Partitions'] as Plist[]) ?? []),
      ...((disk['APFSVolumes'] as Plist[]) ?? []),
    ];
    for (const p of candidates) {
      const mp = p['MountPoint'];
      if (typeof mp === 'string' && mp.startsWith('/Volumes/')) {
        out.push({
          deviceIdentifier: String(p['DeviceIdentifier']),
          wholeDisk: whole,
          mountPoint: mp,
        });
      }
    }
  }
  return out;
}

const FS_MAP: Record<string, string> = {
  msdos: 'vfat',
  exfat: 'exfat',
  ntfs: 'ntfs',
  apfs: 'apfs',
  hfs: 'hfs',
};

/** Normalize `diskutil info -plist` for a partition (+ its whole disk) into a VolumeInfo. */
export function volumeFromInfo(part: Plist, whole: Plist | null): VolumeInfo {
  const bool = (o: Plist | null, k: string) => o?.[k] === true;
  const deviceIdentifier = String(part['DeviceIdentifier']);
  const wholeDisk = String(part['ParentWholeDisk'] ?? deviceIdentifier);
  const bus =
    (part['BusProtocol'] as string | undefined) ??
    (whole?.['BusProtocol'] as string | undefined) ??
    null;
  const virtual = bus === 'Disk Image' || whole?.['VirtualOrPhysical'] === 'Virtual';
  const removableMedia = bool(part, 'RemovableMedia') || bool(whole, 'RemovableMedia');
  const ejectable = bool(part, 'Ejectable') || bool(whole, 'Ejectable');
  const external =
    bool(part, 'RemovableMediaOrExternalDevice') || bool(whole, 'RemovableMediaOrExternalDevice');
  const internal = part['Internal'] === true;
  const fs = String(part['FilesystemType'] ?? '').toLowerCase();
  const volumeUuid = (part['VolumeUUID'] as string | undefined) ?? undefined;
  const mountPoint = (part['MountPoint'] as string | undefined) || null;
  return {
    id: volumeUuid ?? `/dev/${deviceIdentifier}`,
    devicePath: `/dev/${deviceIdentifier}`,
    wholeDisk,
    mountPoint,
    label: String(part['VolumeName'] ?? ''),
    fsType: FS_MAP[fs] ?? (fs || 'other'),
    sizeBytes: Number(part['TotalSize'] ?? part['Size'] ?? 0),
    // Built-in SD slots report Internal=true but RemovableMedia=true: accept via RemovableMedia.
    removable:
      removableMedia || (ejectable && external) || bus === 'USB' || bus === 'Secure Digital',
    internal,
    virtual,
    writable: part['WritableVolume'] === true || part['Writable'] === true,
    bus,
    hostsSystem:
      mountPoint === '/' ||
      part['OSInternalMedia'] === true ||
      part['SystemImage'] === true ||
      (bool(part, 'Bootable') && internal),
    volumeUuid,
  };
}

export class MacDeviceProvider implements DeviceProvider {
  readonly name = 'macos';
  private infoCache = new Map<string, VolumeInfo>();

  async list(): Promise<VolumeInfo[]> {
    const mounted = mountedUnderVolumes(await plistJson(['list', '-plist']));
    const seen = new Set<string>();
    const out: VolumeInfo[] = [];
    for (const m of mounted) {
      const key = `${m.deviceIdentifier}@${m.mountPoint}`;
      seen.add(key);
      let info = this.infoCache.get(key);
      if (!info) {
        try {
          const [part, whole] = await Promise.all([
            plistJson(['info', '-plist', m.deviceIdentifier]),
            m.wholeDisk === m.deviceIdentifier
              ? Promise.resolve(null)
              : plistJson(['info', '-plist', m.wholeDisk]),
          ]);
          info = volumeFromInfo(part, whole);
          this.infoCache.set(key, info);
        } catch {
          continue; // vanished between list and info
        }
      }
      out.push(info);
    }
    for (const key of this.infoCache.keys()) if (!seen.has(key)) this.infoCache.delete(key);
    return out;
  }

  async remount(volume: VolumeInfo): Promise<void> {
    try {
      await run('diskutil', ['unmount', volume.devicePath], { timeout: 60_000 });
    } catch (err) {
      throw new StillOpenError(String((err as { stderr?: string }).stderr || err).trim());
    }
    await reopen(() => run('diskutil', ['mount', volume.devicePath], { timeout: 60_000 }));
  }

  async eject(volume: VolumeInfo): Promise<void> {
    try {
      await run('diskutil', ['eject', volume.wholeDisk], { timeout: 30_000 });
    } catch (err) {
      const text = String((err as { stderr?: string }).stderr ?? (err as Error).message);
      throw new EjectError(/busy|in use|dissented/i.test(text) ? 'busy' : 'failed', text.trim());
    }
  }
}
