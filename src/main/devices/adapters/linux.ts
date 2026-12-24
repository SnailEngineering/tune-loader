import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { EjectError, reopen, StillOpenError, type DeviceProvider, type VolumeInfo } from '../types';

const run = promisify(execFile);

/**
 * Linux adapter for the Pi and Ubuntu (PLAN §3.5): one `lsblk -J -b` per poll plus
 * `/proc/self/mounts` for read-only mounts. Mounting is left to udisks2 automount
 * (`/media/<user>/<LABEL>`); eject is `udisksctl unmount` then `power-off`.
 */

/** One lsblk node. util-linux ≥ 2.37 gives booleans and `mountpoints`; older gives "0"/"1" and `mountpoint`. */
export interface LsblkNode {
  name: string;
  path?: string | null;
  rm?: boolean | string | null;
  hotplug?: boolean | string | null;
  ro?: boolean | string | null;
  tran?: string | null;
  type?: string | null;
  fstype?: string | null;
  label?: string | null;
  uuid?: string | null;
  size?: number | string | null;
  mountpoints?: (string | null)[] | null;
  mountpoint?: string | null;
  children?: LsblkNode[];
}

export const LSBLK_COLUMNS = 'NAME,PATH,PKNAME,RM,HOTPLUG,RO,TRAN,TYPE,FSTYPE,LABEL,UUID,SIZE';

/** Mount points that mean "this disk runs the computer" (PLAN §3.6 rule 2: the Pi's OS is on mmcblk0). */
const SYSTEM_MOUNTS = new Set([
  '/',
  '/boot',
  '/boot/firmware',
  '/boot/efi',
  '/efi',
  '/home',
  '/usr',
  '/var',
  '[SWAP]',
]);

const FS_MAP: Record<string, string> = {
  vfat: 'vfat',
  exfat: 'exfat',
  ntfs: 'ntfs',
  ntfs3: 'ntfs',
  ext4: 'ext4',
  hfsplus: 'hfs',
  apfs: 'apfs',
};

const flag = (v: boolean | string | null | undefined) => v === true || v === '1';

function mountsOf(n: LsblkNode): string[] {
  const list = n.mountpoints ?? (n.mountpoint !== undefined ? [n.mountpoint] : []);
  return list.filter((m): m is string => !!m);
}

function descendants(n: LsblkNode): LsblkNode[] {
  return [n, ...(n.children ?? []).flatMap(descendants)];
}

/** Parse `/proc/self/mounts` into mount point → options (octal escapes like `\040` decoded). */
export function parseMounts(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const unescape = (s: string) =>
    s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
  for (const line of text.split('\n')) {
    const [, mnt, , opts] = line.split(' ');
    if (mnt && opts) out.set(unescape(mnt), opts.split(','));
  }
  return out;
}

/** Normalize lsblk JSON into one VolumeInfo per filesystem (partitions, or whole-disk "superfloppy" cards). */
export function volumesFromLsblk(
  json: { blockdevices?: LsblkNode[] },
  mountOptions: Map<string, string[]> = new Map(),
): VolumeInfo[] {
  const out: VolumeInfo[] = [];
  for (const disk of json.blockdevices ?? []) {
    const all = descendants(disk);
    const hostsSystem = all.some(
      (n) => n.fstype === 'swap' || mountsOf(n).some((m) => SYSTEM_MOUNTS.has(m)),
    );
    const tran = disk.tran ?? null;
    const diskRemovable = flag(disk.rm) || flag(disk.hotplug) || tran === 'usb' || tran === 'mmc';
    const wholeDisk = disk.path ?? `/dev/${disk.name}`;
    for (const n of all) {
      if (!n.fstype || n.fstype === 'swap') continue;
      if (n !== disk && n.type !== 'part') continue; // crypt/lvm layers: not cards
      const mountPoint = mountsOf(n)[0] ?? null;
      const removable = diskRemovable || flag(n.rm) || flag(n.hotplug);
      const readOnly =
        flag(n.ro) ||
        flag(disk.ro) ||
        (mountPoint !== null && (mountOptions.get(mountPoint) ?? []).includes('ro'));
      const fs = n.fstype.toLowerCase();
      const devicePath = n.path ?? `/dev/${n.name}`;
      out.push({
        id: n.uuid ?? devicePath,
        devicePath,
        wholeDisk,
        mountPoint,
        label: n.label ?? '',
        fsType: FS_MAP[fs] ?? 'other',
        sizeBytes: Number(n.size ?? 0),
        removable,
        internal: !removable,
        virtual: disk.type === 'loop' || disk.name.startsWith('zram'),
        writable: !readOnly,
        bus: tran,
        hostsSystem,
        volumeUuid: n.uuid ?? undefined,
      });
    }
  }
  return out;
}

async function lsblk(): Promise<{ blockdevices?: LsblkNode[] }> {
  const opts = { maxBuffer: 8 * 1024 * 1024, timeout: 15_000 };
  try {
    const { stdout } = await run('lsblk', ['-J', '-b', '-o', `${LSBLK_COLUMNS},MOUNTPOINTS`], opts);
    return JSON.parse(stdout) as { blockdevices?: LsblkNode[] };
  } catch (err) {
    // util-linux < 2.37 has no MOUNTPOINTS column.
    if (!/unknown column/i.test(String((err as { stderr?: string }).stderr ?? ''))) throw err;
    const { stdout } = await run('lsblk', ['-J', '-b', '-o', `${LSBLK_COLUMNS},MOUNTPOINT`], opts);
    return JSON.parse(stdout) as { blockdevices?: LsblkNode[] };
  }
}

export class LinuxDeviceProvider implements DeviceProvider {
  readonly name = 'linux';

  async list(): Promise<VolumeInfo[]> {
    const [json, mounts] = await Promise.all([
      lsblk(),
      readFile('/proc/self/mounts', 'utf8').then(parseMounts, () => new Map<string, string[]>()),
    ]);
    return volumesFromLsblk(json, mounts);
  }

  async mount(volume: VolumeInfo): Promise<void> {
    try {
      await run('udisksctl', ['mount', '--no-user-interaction', '-b', volume.devicePath], {
        timeout: 30_000,
      });
    } catch (err) {
      const text = String((err as { stderr?: string }).stderr ?? (err as Error).message);
      if (!/already mounted/i.test(text)) throw new Error(text.trim(), { cause: err });
    }
  }

  async remount(volume: VolumeInfo): Promise<void> {
    try {
      await run('udisksctl', ['unmount', '--no-user-interaction', '-b', volume.devicePath], {
        timeout: 60_000,
      });
    } catch (err) {
      throw new StillOpenError(String((err as { stderr?: string }).stderr || err).trim());
    }
    await reopen(() => this.mount(volume));
  }

  async eject(volume: VolumeInfo): Promise<void> {
    await run('sync', [], { timeout: 60_000 }).catch(() => undefined);
    try {
      await run('udisksctl', ['unmount', '--no-user-interaction', '-b', volume.devicePath], {
        timeout: 60_000,
      });
    } catch (err) {
      const text = String((err as { stderr?: string }).stderr ?? (err as Error).message);
      if (!/not mounted/i.test(text))
        throw new EjectError(/busy|in use/i.test(text) ? 'busy' : 'failed', text.trim());
    }
    // Cuts power to USB readers so the light goes off; built-in SD slots refuse, which is fine.
    await run('udisksctl', ['power-off', '--no-user-interaction', '-b', volume.wholeDisk], {
      timeout: 30_000,
    }).catch(() => undefined);
  }
}
