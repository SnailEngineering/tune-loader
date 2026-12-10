import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EjectError, type DeviceProvider, type VolumeInfo } from '../types';

const run = promisify(execFile);

/**
 * Windows adapter (PLAN §3.5): one PowerShell CIM query per poll that joins each logical disk to
 * its physical drive (so USB readers reporting DriveType 3 are still seen), and Shell "Eject".
 */

export interface WinDisk {
  DeviceID: string;
  /** 2 removable, 3 fixed, 4 network, 5 CD-ROM. */
  DriveType: number | null;
  VolumeName: string | null;
  FileSystem: string | null;
  Size: number | string | null;
  FreeSpace?: number | string | null;
  VolumeSerialNumber: string | null;
  /** 0 unknown, 1 readable, 2 writeable, 3 read/write. */
  Access: number | null;
  DiskIndex: number | null;
  InterfaceType: string | null;
  MediaType: string | null;
  Model: string | null;
}

export interface WinSnapshot {
  SystemDrive: string;
  /** ConvertTo-Json gives a bare object, not an array, when there is one disk. */
  Disks: WinDisk[] | WinDisk | null;
}

export const LIST_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$out = @()
foreach ($ld in Get-CimInstance Win32_LogicalDisk) {
  $part = @(Get-CimAssociatedInstance -InputObject $ld -ResultClassName Win32_DiskPartition)[0]
  $drive = $null
  if ($part) { $drive = Get-CimAssociatedInstance -InputObject $part -ResultClassName Win32_DiskDrive }
  $out += [pscustomobject]@{
    DeviceID = $ld.DeviceID; DriveType = $ld.DriveType; VolumeName = $ld.VolumeName
    FileSystem = $ld.FileSystem; Size = $ld.Size; FreeSpace = $ld.FreeSpace
    VolumeSerialNumber = $ld.VolumeSerialNumber; Access = $ld.Access
    DiskIndex = $drive.Index; InterfaceType = $drive.InterfaceType
    MediaType = $drive.MediaType; Model = $drive.Model
  }
}
[pscustomobject]@{ SystemDrive = $env:SystemDrive; Disks = $out } | ConvertTo-Json -Depth 3 -Compress
`;

const FS_MAP: Record<string, string> = { fat32: 'vfat', fat: 'vfat', exfat: 'exfat', ntfs: 'ntfs' };

/** Normalize the PowerShell snapshot into VolumeInfo (drives with no media are skipped). */
export function volumesFromWindows(snap: WinSnapshot): VolumeInfo[] {
  const disks = snap.Disks ? (Array.isArray(snap.Disks) ? snap.Disks : [snap.Disks]) : [];
  const sys = (snap.SystemDrive || 'C:').toUpperCase();
  const systemDisks = new Set(
    disks
      .filter((d) => d.DeviceID.toUpperCase() === sys && d.DiskIndex !== null)
      .map((d) => d.DiskIndex),
  );
  const out: VolumeInfo[] = [];
  for (const d of disks) {
    if (d.DriveType === 4 || d.DriveType === 5) continue; // network share, optical drive
    if (d.Size === null || d.Size === undefined) continue; // reader slot with no card in it
    const letter = d.DeviceID.toUpperCase();
    const usbRemovable = d.InterfaceType === 'USB' && /removable/i.test(d.MediaType ?? '');
    const removable = d.DriveType === 2 || usbRemovable;
    const fs = (d.FileSystem ?? '').toLowerCase();
    out.push({
      id: d.VolumeSerialNumber ?? letter,
      devicePath: letter,
      wholeDisk: letter,
      mountPoint: `${letter}\\`,
      label: d.VolumeName ?? '',
      fsType: FS_MAP[fs] ?? 'other',
      sizeBytes: Number(d.Size),
      removable,
      internal: !removable,
      virtual: /virtual disk/i.test(d.Model ?? ''),
      writable: d.Access !== 1,
      bus: d.InterfaceType,
      hostsSystem: letter === sys || (d.DiskIndex !== null && systemDisks.has(d.DiskIndex)),
      volumeUuid: d.VolumeSerialNumber ?? undefined,
    });
  }
  return out;
}

const powershell = (script: string, timeout: number) =>
  run(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { maxBuffer: 8 * 1024 * 1024, timeout, windowsHide: true },
  );

export class WindowsDeviceProvider implements DeviceProvider {
  readonly name = 'windows';

  async list(): Promise<VolumeInfo[]> {
    const { stdout } = await powershell(LIST_SCRIPT, 20_000);
    return volumesFromWindows(
      JSON.parse(stdout || '{"SystemDrive":"C:","Disks":null}') as WinSnapshot,
    );
  }

  async eject(volume: VolumeInfo): Promise<void> {
    const letter = volume.devicePath.replace(/[^A-Za-z:]/g, '');
    if (!/^[A-Za-z]:$/.test(letter))
      throw new EjectError('failed', `bad drive ${volume.devicePath}`);
    // Shell "Eject" flushes and dismounts like Explorer does; then wait for the letter to go.
    const script = `
(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${letter}').InvokeVerb('Eject')
for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 500
  $d = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${letter}'"
  if (-not $d -or -not $d.Size) { 'gone'; exit 0 }
}
'still-there'`;
    let stdout: string;
    try {
      ({ stdout } = await powershell(script, 30_000));
    } catch (err) {
      throw new EjectError('failed', String((err as Error).message));
    }
    if (!stdout.includes('gone'))
      throw new EjectError('busy', `${letter} is still in use; close any windows showing it`);
  }
}
