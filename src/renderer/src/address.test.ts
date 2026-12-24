import { describe, expect, it } from 'vitest';
import { httpInstead } from './address';

describe('httpInstead', () => {
  it.each(['not-https', 'unreachable', 'timeout', 'tls-untrusted'] as const)(
    'offers http after %s when no scheme was typed',
    (code) => {
      expect(httpInstead(' music.home:8096 ', code)).toBe('http://music.home:8096');
    },
  );

  it('offers nothing when a scheme was typed, or for other failures', () => {
    expect(httpInstead('https://music.home', 'tls-untrusted')).toBeNull();
    expect(httpInstead('http://music.home', 'unreachable')).toBeNull();
    expect(httpInstead('music.home', 'not-found')).toBeNull();
    expect(httpInstead('music.home', null)).toBeNull();
  });
});
