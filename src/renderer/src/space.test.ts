import { describe, expect, it } from 'vitest';
import { meter } from './space';

const GB = 1e9;
const card = (roomBytes: number, pendingAddBytes = 0, sizeBytes = 32 * GB) =>
  meter({ sizeBytes, roomBytes, pendingAddBytes });

describe('meter', () => {
  it('counts what is kept back as used', () => {
    const empty = card(31.36 * GB);
    expect(empty.full).toBeCloseTo(2);
    expect(empty.coming).toBe(0);
  });

  it('shows what is waiting apart from what stays', () => {
    const half = card(15.36 * GB, 16 * GB);
    expect(half.full).toBeCloseTo(52);
    expect(half.coming).toBeCloseTo(50);
    expect(half.staying).toBeCloseTo(2);
  });

  it('is full with no room left', () => {
    const full = card(0, 8 * GB);
    expect(full.full).toBe(100);
    expect(full.staying + full.coming).toBe(100);
    expect(card(0, 40 * GB)).toEqual({ full: 100, staying: 0, coming: 100 });
  });

  it('shows nothing for a card with no size', () => {
    expect(card(0, 0, 0)).toEqual({ full: 0, staying: 0, coming: 0 });
  });
});
