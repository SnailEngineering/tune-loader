/** A mounted (or mountable) volume as reported by the OS (PLAN §3.5), normalized across OSes. */
export interface VolumeInfo {
  /** Stable identity: the volume UUID/serial when known, else the device path. */
  id: string;
  /** e.g. /dev/disk4s1, /dev/sdb1, E: */
  devicePath: string;
  /** Whole-disk identifier used for eject, e.g. disk4, /dev/sdb, E: */
  wholeDisk: string;
  mountPoint: string | null;
  label: string;
  /** Normalized: vfat | exfat | ntfs | apfs | hfs | ext4 | other */
  fsType: string;
  sizeBytes: number;
  /** OS says removable/ejectable/hotplug, or the transport is USB/SD. */
  removable: boolean;
  /** Built into the machine (internal SSD, or a built-in SD slot). */
  internal: boolean;
  /** A disk image / virtual device (dev testing only). */
  virtual: boolean;
  writable: boolean;
  bus: string | null;
  /** True when this volume or its disk hosts the OS (/, /boot, %SystemDrive%...). */
  hostsSystem: boolean;
  volumeUuid?: string;
}

export interface DeviceProvider {
  readonly name: string;
  list(): Promise<VolumeInfo[]>;
  eject(volume: VolumeInfo): Promise<void>;
  /** Mount an inserted but unmounted card (Linux without automount). */
  mount?(volume: VolumeInfo): Promise<void>;
}

export class EjectError extends Error {
  constructor(
    readonly reason: 'busy' | 'failed',
    message: string,
  ) {
    super(message);
    this.name = 'EjectError';
  }
}
