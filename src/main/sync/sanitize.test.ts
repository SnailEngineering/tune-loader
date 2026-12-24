import { describe, expect, it } from 'vitest';
import {
  dedupe,
  fitFolder,
  fitName,
  MAX_RELATIVE_PATH,
  sanitizeComponent,
  sanitizeFilename,
  truncateUnits,
} from './sanitize';

const U = { asciiOnly: false };
const A = { asciiOnly: true };

describe('sanitizeComponent (PLAN §5.2)', () => {
  it.each([
    ['plain', 'Happy Songs', 'Happy Songs'],
    ['illegal chars', 'Café Señor: Ça Va?', 'Café Señor_ Ça Va_'],
    ['all illegal', '<>:"/\\|?*', '_________'],
    ['control chars', 'a\u0001b\u007fc', 'a_b_c'],
    ['collapse whitespace', 'a   b\t\tc', 'a b c'],
    ['trailing dot', 'Trailing dot.', 'Trailing dot'],
    ['leading/trailing spaces and dots', ' . .Hello. . ', 'Hello'],
    ['reserved CON', 'CON', 'CON_'],
    ['reserved lowercase', 'nul', 'nul_'],
    ['reserved com1', 'COM1', 'COM1_'],
    ['reserved with ext-like', 'aux.txt', 'aux.txt_'],
    ['not reserved', 'CONSOLE', 'CONSOLE'],
    ['empty', '', 'Unknown'],
    ['only dots', '...', 'Unknown'],
    ['only spaces', '   ', 'Unknown'],
    ['emoji kept', 'Party 🎉 Time', 'Party 🎉 Time'],
    ['NFD → NFC', 'Café', 'Café'],
    ['reserved LPT9', 'LPT9', 'LPT9_'],
    ['COM0 is not reserved', 'COM0', 'COM0'],
    ['reserved PRN mixed case', 'Prn', 'Prn_'],
    ['newline', 'Line\nBreak', 'Line Break'],
    ['NUL byte', 'a\u0000b', 'a_b'],
    ['slash in title', 'AC/DC', 'AC_DC'],
    ['backslash', 'a\\b', 'a_b'],
    ['pipe and star', 'a|b*c', 'a_b_c'],
    ['question at end', 'Why?', 'Why_'],
    ['inner dots kept', 'Mr. Blue Sky', 'Mr. Blue Sky'],
    ['leading dot (hidden on unix)', '.hidden', 'hidden'],
    ['unicode letters kept', 'Ñandú Ünïcode', 'Ñandú Ünïcode'],
    ['CJK kept', '音楽', '音楽'],
  ])('%s', (_label, input, expected) => {
    expect(sanitizeComponent(input, U)).toBe(expected);
  });

  it.each([
    ['umlauts', 'Über Größe', 'Ueber Groesse'],
    ['accents', 'Café Señor Ça Va', 'Cafe Senor Ca Va'],
    ['smart quotes', '“Hello” it’s me', '"Hello" it\'s me'.replace(/"/g, '_')],
    ['dashes and ellipsis', 'A – B … C', 'A - B ... C'],
    ['emoji dropped', 'Party 🎉 Time', 'Party Time'],
    ['CJK dropped → Unknown', '音楽', 'Unknown'],
    ['nordic', 'Ærø Ålborg', 'AEro Alborg'],
  ])('ascii-only: %s', (_label, input, expected) => {
    expect(sanitizeComponent(input, A)).toBe(expected);
  });

  it('truncates to 64 units by default without splitting surrogates', () => {
    const long =
      'A Very Long Title That Goes On And On And On Well Past What Any Small Player Screen Could Ever Show';
    expect(sanitizeComponent(long, U)).toHaveLength(63); // 64th char is a space: trimmed
    expect(sanitizeComponent('y'.repeat(100), U)).toHaveLength(64);
    const emoji = 'x'.repeat(63) + '🎉🎉';
    const out = sanitizeComponent(emoji, U);
    expect(out).toBe('x'.repeat(63));
    expect(truncateUnits('ab🎉', 3)).toBe('ab');
  });

  it('truncation never leaves a trailing dot or space', () => {
    expect(sanitizeComponent('x'.repeat(63) + ' y', U).endsWith(' ')).toBe(false);
    expect(sanitizeComponent('x'.repeat(63) + '.y', U).endsWith('.')).toBe(false);
  });

  it('respects a hard max of 255', () => {
    expect(
      sanitizeComponent('x'.repeat(400), { asciiOnly: false, maxComponent: 1000 }),
    ).toHaveLength(255);
  });
});

describe('sanitizeFilename', () => {
  it('keeps the extension within the component limit', () => {
    const f = sanitizeFilename('05 - ' + 'Long '.repeat(30), 'MP3', U);
    expect(f.endsWith('.mp3')).toBe(true);
    expect(f.length).toBeLessThanOrEqual(64);
  });
  it('sanitizes the stem', () => {
    expect(sanitizeFilename('01 - Qué Tal? / Sí*', 'mp3', U)).toBe('01 - Qué Tal_ _ Sí_.mp3');
    expect(sanitizeFilename('03 - CON', 'mp3', U)).toBe('03 - CON.mp3');
    expect(sanitizeFilename('CON', 'mp3', U)).toBe('CON_.mp3');
    expect(sanitizeFilename('04 - Trailing dot.', 'mp3', U)).toBe('04 - Trailing dot.mp3');
  });
});

describe('dedupe (case-insensitive)', () => {
  it('appends (2), (3) for case-insensitive collisions', () => {
    const taken = new Set<string>();
    expect(dedupe('Song.mp3', taken)).toBe('Song.mp3');
    expect(dedupe('song.MP3', taken)).toBe('song (2).MP3');
    expect(dedupe('SONG.mp3', taken)).toBe('SONG (3).mp3');
    expect(dedupe('Folder', taken)).toBe('Folder');
    expect(dedupe('folder', taken)).toBe('folder (2)');
  });
});

describe('fitting a path', () => {
  it('leaves short folders and names alone', () => {
    expect(fitFolder(['Music', 'A', 'B'], MAX_RELATIVE_PATH)).toEqual(['Music', 'A', 'B']);
    expect(fitName('01 - C.mp3', 170)).toBe('01 - C.mp3');
  });
  it('shortens album first, then artist, never the root', () => {
    const parts = ['Music', 'x'.repeat(64), 'y'.repeat(64)];
    const out = fitFolder(parts, 100);
    expect(out.join('/')).toHaveLength(100);
    expect(out).toEqual(['Music', 'x'.repeat(64), `${'y'.repeat(27)}~1`]);
    const tighter = fitFolder(parts, 40);
    expect(tighter).toEqual(['Music', `${'x'.repeat(25)}~1`, 'yyyy~1']);
    expect(fitFolder(['Music', 'z'.repeat(64)], 30)).toEqual(['Music', `${'z'.repeat(22)}~1`]);
  });
  it('shortens a name and keeps its extension', () => {
    expect(fitName(`01 - ${'z'.repeat(55)}.mp3`, 20)).toBe('01 - zzzzzzzzz~1.mp3');
  });
  it('keeps a numbered name within the limit', () => {
    const taken = new Set(['abcdefgh.mp3']);
    expect(dedupe('abcdefgh.mp3', taken, 12)).toBe('abcd (2).mp3');
  });
});
