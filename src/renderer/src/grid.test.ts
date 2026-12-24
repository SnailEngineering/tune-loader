import { describe, expect, it } from 'vitest';
import { letterOf, nextIndex } from './grid';

describe('nextIndex', () => {
  // Three columns, seven tiles: the last row holds one.
  const at = (key: string, index: number) => nextIndex(key, index, 7, 3);

  it('moves along and stops at the ends', () => {
    expect(at('ArrowRight', 0)).toBe(1);
    expect(at('ArrowRight', 2)).toBe(3);
    expect(at('ArrowRight', 6)).toBe(6);
    expect(at('ArrowLeft', 3)).toBe(2);
    expect(at('ArrowLeft', 0)).toBe(0);
    expect(at('Home', 5)).toBe(0);
    expect(at('End', 1)).toBe(6);
  });

  it('moves up and down a row', () => {
    expect(at('ArrowDown', 1)).toBe(4);
    expect(at('ArrowUp', 4)).toBe(1);
    expect(at('ArrowUp', 1)).toBe(1);
    // Below is the short last row: its end.
    expect(at('ArrowDown', 5)).toBe(6);
    expect(at('ArrowDown', 6)).toBe(6);
  });

  it('leaves other keys alone', () => {
    expect(at('Tab', 0)).toBeNull();
    expect(at('Enter', 0)).toBeNull();
    expect(at(' ', 0)).toBeNull();
  });
});

describe('letterOf', () => {
  it('goes by the sort name', () => {
    expect(letterOf('Éa')).toBe('E');
    expect(letterOf('beatles')).toBe('B'); // "The Beatles"
    expect(letterOf('Zebra')).toBe('Z');
  });

  it('skips what is not a letter or number at the start', () => {
    expect(letterOf("'round midnight")).toBe('R');
    expect(letterOf('(a) quiet one')).toBe('A');
  });

  it('puts numbers, other alphabets and nothing under #', () => {
    for (const name of ['2Pac', '0000000002pac', 'Песни', 'こども', 'Øya', '🌙', ''])
      expect(letterOf(name)).toBe('#');
  });
});
