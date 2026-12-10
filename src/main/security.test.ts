import { describe, expect, it } from 'vitest';
import { isAllowedNavigation } from './security';

describe('isAllowedNavigation', () => {
  it('allows the dev server origin only in dev', () => {
    expect(isAllowedNavigation('http://localhost:5173/#/x', 'http://localhost:5173')).toBe(true);
    expect(isAllowedNavigation('https://evil.example/', 'http://localhost:5173')).toBe(false);
  });
  it('allows only file: in production', () => {
    expect(isAllowedNavigation('file:///app/index.html', null)).toBe(true);
    expect(isAllowedNavigation('https://example.com', null)).toBe(false);
  });
  it('rejects garbage', () => {
    expect(isAllowedNavigation('not a url', null)).toBe(false);
  });
});
