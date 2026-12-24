import { useLayoutEffect, useRef } from 'react';

/** A tile, by what it stands for, so it can be found again. */
export const find = (key: string) =>
  document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);

/**
 * Scrolls so that `el` is `top` pixels down the window. Tiles coming into view take their real
 * height only then, so it looks again for a few frames.
 */
export function settle(el: HTMLElement, top: number, frames = 12) {
  const off = el.getBoundingClientRect().top - top;
  if (Math.abs(off) > 1) window.scrollBy(0, off);
  if (frames) requestAnimationFrame(() => settle(el, top, frames - 1));
}

type Place = { key: string; top: number };

/**
 * Keeps a reader's place between screens: a page opens at its top, and going back to the view
 * it was opened from puts the same tile where it was, with the focus.
 */
export function usePlaces<View extends { kind: string }>(view: View | null) {
  const places = useRef(new WeakMap<View, Place>());
  useLayoutEffect(() => {
    if (!view) return;
    const place = places.current.get(view);
    places.current.delete(view);
    const el = place && find(place.key);
    if (el) {
      el.focus({ preventScroll: true });
      settle(el, place.top);
      return;
    }
    window.scrollTo(0, 0);
    // A new page, or a tile that is gone: start at the heading. A tab keeps the focus it has.
    if (view.kind === 'tab' && !place) return;
    const start = document.querySelector<HTMLElement>('.content h2, .tab--on');
    start?.focus({ preventScroll: true });
  }, [view]);
  return {
    /** Call on leaving `from` through the tile with `key`. */
    leave: (from: View, key: string) => {
      const el = find(key);
      if (el) places.current.set(from, { key, top: el.getBoundingClientRect().top });
    },
    /** The tile that led away from `from` is going: come back to the start of it. */
    forget: (from: View) => places.current.set(from, { key: '', top: 0 }),
  };
}
