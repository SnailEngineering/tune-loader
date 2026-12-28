import { describe, expect, it } from 'vitest';
import { about, count, duration, fullness, room, size } from './words';

describe('count', () => {
  it.each([
    [0, '0 songs'],
    [1, '1 song'],
    [2, '2 songs'],
  ])('%i', (n, text) => expect(count(n, 'song')).toBe(text));
});

describe('duration', () => {
  it.each([
    [undefined, ''],
    [0, ''],
    [400, ''],
    [9_000, '0:09'],
    [185_000, '3:05'],
    [3_599_400, '59:59'],
    [3_599_600, '1:00:00'],
    [11_000_000, '3:03:20'],
    [90_000_000, '25:00:00'],
  ])('%s', (ms, text) => expect(duration(ms)).toBe(text));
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
    [95, 'Almost full'],
    [98.9, 'Almost full'],
    [99, 'Full'],
    [100, 'Full'],
  ])('%d%%', (percent, text) => expect(fullness(percent)).toBe(text));
});

describe('room', () => {
  it.each([
    [0, 'No room left'],
    [999_999, 'No room left'],
    [1_200_000_000, '1.2 GB left'],
  ])('%i', (bytes, text) => expect(room(bytes)).toBe(text));
});
