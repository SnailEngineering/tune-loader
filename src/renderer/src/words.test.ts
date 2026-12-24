import { describe, expect, it } from 'vitest';
import { about, count, fullness, size } from './words';

describe('count', () => {
  it.each([
    [0, '0 songs'],
    [1, '1 song'],
    [2, '2 songs'],
  ])('%i', (n, text) => expect(count(n, 'song')).toBe(text));
});

describe('size', () => {
  it.each([
    [0, 'less than 1 MB'],
    [999_999, 'less than 1 MB'],
    [1_000_000, '1 MB'],
    [340_000_000, '340 MB'],
    [999_400_000, '999 MB'],
    [999_600_000, '1.0 GB'],
    [3_200_000_000, '3.2 GB'],
    [9_940_000_000, '9.9 GB'],
    [9_990_000_000, '10 GB'],
    [32_000_000_000, '32 GB'],
  ])('%i', (bytes, text) => expect(size(bytes)).toBe(text));
});

describe('about', () => {
  it('leaves out "about" where the size is already vague', () => {
    expect(about(500)).toBe('less than 1 MB');
    expect(about(340_000_000)).toBe('about 340 MB');
  });
});

describe('fullness', () => {
  it.each([
    [0, 'Lots of room'],
    [74.9, 'Lots of room'],
    [75, 'Almost full'],
    [94.9, 'Almost full'],
    [95, 'Full'],
    [100, 'Full'],
  ])('%d%%', (percent, text) => expect(fullness(percent)).toBe(text));
});
