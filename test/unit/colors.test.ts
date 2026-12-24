import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COLORS, INK, contrast, onColor } from '../../src/renderer/src/colors';

const css = readFileSync(join(import.meta.dirname, '../../src/renderer/src/styles.css'), 'utf8');
const [light, dark] = css.split('@media (prefers-color-scheme: dark)');
const value = (block: string, name: string) =>
  new RegExp(`${name}: (#[0-9a-f]{6});`).exec(block)![1]!;

describe('text on kid colors', () => {
  it.each(COLORS)('reads on %s', (color) => {
    expect(contrast(color, onColor(color))).toBeGreaterThanOrEqual(4.5);
  });

  it('uses white only on the darker ones', () => {
    expect(COLORS.filter((c) => onColor(c) === '#ffffff')).toEqual(['#E0245E', '#7B3FE4']);
    expect(onColor('#000000')).toBe('#ffffff');
    expect(onColor('#ffffff')).toBe(INK);
  });

  it('reads on the color used where no kid is chosen', () => {
    expect(value(light!, '--on-kid')).toBe(INK);
    expect(contrast(value(light!, '--accent'), INK)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('outlines of controls', () => {
  it.each([
    ['light', light!],
    ['dark', dark!],
  ])('show against the page and cards in %s', (_, block) => {
    for (const on of ['--bg', '--card'])
      expect(contrast(value(block, '--outline'), value(block, on))).toBeGreaterThanOrEqual(3);
  });
});

describe('the style sheet', () => {
  it("puts the right text color on every button in the kid's color", () => {
    const filled = [...css.matchAll(/([^{}]+)\{([^{}]*background: var\(--kid-color[^{}]*)\}/g)];
    // The bars of a meter or progress line carry no text.
    const texted = filled.filter(([, selector]) => !selector!.includes('__bar'));
    expect(texted.length).toBeGreaterThanOrEqual(6);
    for (const [, selector, body] of texted)
      expect([selector!.trim(), body]).toEqual([
        selector!.trim(),
        expect.stringMatching(/\bcolor: var\(--on-kid\);/),
      ]);
  });
});
