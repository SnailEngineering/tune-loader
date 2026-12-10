import { isAbsolute, relative, resolve } from 'node:path';
import type { VolumeInfo } from './types';

/**
 * Drive safety rules (PLAN §3.6). A volume is an eligible card only if every rule passes.
 * Pure and table-tested; the sync engine re-checks before every write.
 */

export interface SafetyContext {
  /** Parent-configured size cap (default 256 GB) so a big backup disk is never a target. */
  maxEligibleBytes: number;
  /** Volume IDs the parent explicitly trusted in parent mode. */
  trustedVolumeIds: readonly string[];
  /** Paths the app owns (executable dir, userData, staging): a volume containing any is out. */
  appPaths: readonly string[];
  /** Dev/test only: accept disk images (e.g. an hdiutil FAT image) as cards. */
  allowVirtual: boolean;
}

export type RejectReason =
  | 'not-mounted'
  | 'system-volume'
  | 'not-removable'
  | 'virtual'
  | 'contains-app'
  | 'too-big'
  | 'read-only'
  | 'unsupported-fs';

export interface Classification {
  eligible: boolean;
  reasons: RejectReason[];
}

const SUPPORTED_FS = new Set(['vfat', 'exfat']);

export function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function classifyVolume(v: VolumeInfo, ctx: SafetyContext): Classification {
  const reasons: RejectReason[] = [];
  const trusted = ctx.trustedVolumeIds.includes(v.id);

  if (!v.mountPoint) reasons.push('not-mounted');
  if (v.hostsSystem) reasons.push('system-volume'); // never overridable, not even by trust
  if (!v.removable && !trusted) reasons.push('not-removable');
  if (v.virtual && !ctx.allowVirtual) reasons.push('virtual');
  if (v.mountPoint && ctx.appPaths.some((p) => isInside(v.mountPoint!, p)))
    reasons.push('contains-app');
  if (v.sizeBytes > ctx.maxEligibleBytes && !trusted) reasons.push('too-big');
  if (!v.writable) reasons.push('read-only');
  if (!SUPPORTED_FS.has(v.fsType) && !trusted) reasons.push('unsupported-fs');

  return { eligible: reasons.length === 0, reasons };
}
