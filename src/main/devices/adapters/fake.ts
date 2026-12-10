import { existsSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { DeviceProvider, VolumeInfo } from '../types';

/**
 * Development and test provider (PLAN §3.5): each configured directory that exists is a
 * removable FAT card. Deleting the directory simulates pulling the card out; eject is a no-op.
 * Enabled with OFFLINE_SYNCER_FAKE_DEVICES=/path/a:/path/b (path.delimiter separated).
 */
function identity(dir: string): string {
  const st = statSync(dir, { bigint: true });
  return `${st.ino}:${st.birthtimeNs}`;
}

export class FakeDeviceProvider implements DeviceProvider {
  readonly name = 'fake';
  /**
   * Ejected card dirs, by identity: a re-created dir is a new card. Linux reuses a freed inode
   * at once, so the identity includes the birth time (where the filesystem records one).
   */
  private readonly ejected = new Map<string, string>();

  constructor(
    private readonly dirs: string[],
    /** Pretend card size (default 32 GiB); the host disk's real size would trip the size rule. */
    private readonly capacityBytes = 32 * 1024 ** 3,
  ) {}

  static fromEnv(
    value: string | undefined,
    delimiter: string,
    capacity?: string,
  ): FakeDeviceProvider | null {
    if (!value) return null;
    return new FakeDeviceProvider(
      value
        .split(delimiter)
        .filter(Boolean)
        .map((d) => resolve(d)),
      Number(capacity) || undefined,
    );
  }

  async list(): Promise<VolumeInfo[]> {
    const out: VolumeInfo[] = [];
    for (const dir of this.dirs) {
      if (!existsSync(dir) || !statSync(dir).isDirectory()) {
        this.ejected.delete(dir); // pulled out: the next insert is a fresh card
        continue;
      }
      if (this.ejected.get(dir) === identity(dir)) continue;
      out.push({
        id: `fake:${dir}`,
        devicePath: `fake:${dir}`,
        wholeDisk: `fake:${dir}`,
        mountPoint: dir,
        label: basename(dir).toUpperCase(),
        fsType: 'vfat',
        sizeBytes: this.capacityBytes,
        removable: true,
        internal: false,
        virtual: false,
        writable: true,
        bus: 'Fake',
        hostsSystem: false,
      });
    }
    return out;
  }

  async eject(volume: VolumeInfo): Promise<void> {
    if (volume.mountPoint && existsSync(volume.mountPoint)) {
      this.ejected.set(volume.mountPoint, identity(volume.mountPoint));
    }
  }
}
