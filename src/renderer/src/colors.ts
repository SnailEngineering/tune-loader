/** Text on a kid's own color. White is hard to read on most of them (contrast 1.8 to 3). */

/** The colors a kid can have. */
export const COLORS = ['#FF7A00', '#E0245E', '#7B3FE4', '#1D9BF0', '#00A86B', '#F5B800'];

export const INK = '#1b1b1f';

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

/** WCAG contrast between two #rrggbb colors, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

/** White where it reads well enough (WCAG AA), else ink. */
export function onColor(background: string): '#ffffff' | typeof INK {
  return contrast(background, '#ffffff') >= 4.5 ? '#ffffff' : INK;
}

/** The CSS variables for everything inside a kid's part of the app. */
export function kidStyle(color: string): Record<string, string> {
  return { '--kid-color': color, '--on-kid': onColor(color) };
}
