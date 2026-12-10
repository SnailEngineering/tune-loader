import { describe, expect, it } from 'vitest';
import { compareVersions, isSupportedJellyfin } from './versions';

describe('versions', () => {
  it.each([
    ['12.4.0', '12.0.0', 1],
    ['12.0', '12.0.0', 0],
    ['10.11.11', '12.0.0', -1],
    ['12.10.0', '12.9.0', 1],
    ['12.0.0-rc7', '12.0.0', 0],
  ])('compare %s vs %s', (a, b, expected) => {
    expect(compareVersions(a, b)).toBe(expected);
  });

  it('gates on 12.0 (PLAN Q1)', () => {
    expect(isSupportedJellyfin('12.4.0')).toBe(true);
    expect(isSupportedJellyfin('12.0.0')).toBe(true);
    expect(isSupportedJellyfin('10.11.11')).toBe(false);
  });
});
