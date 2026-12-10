/** Compare dotted numeric versions ("12.4.0" vs "12.0"). Non-numeric suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.split(/[.+-]/).map((p) => Number.parseInt(p, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

export const MIN_JELLYFIN_VERSION = '12.0.0';

export function isSupportedJellyfin(version: string): boolean {
  return compareVersions(version, MIN_JELLYFIN_VERSION) >= 0;
}
