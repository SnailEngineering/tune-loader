import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { nextIndex } from '../grid';

const TILES = ':scope > button, :scope > .tilebox > .tile';
const top = (el: HTMLElement) => Math.round(el.getBoundingClientRect().top);

/** A tile with a button of its own on top: buttons can't go inside each other. */
export function TileBox({ children }: { children: ReactNode }) {
  return <div className="tilebox">{children}</div>;
}

/**
 * A grid of tiles that is one stop for Tab; the arrows, Home and End move inside it. Its
 * children are buttons with a `data-key`, or a `TileBox` with one and a second button, which is
 * the next stop for Tab after its tile.
 */
export function Grid({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const current = useRef<string | undefined>(undefined);
  const tiles = () => [...ref.current!.querySelectorAll<HTMLElement>(TILES)];
  const tileOf = (el: HTMLElement) =>
    el.closest('.tilebox')?.querySelector<HTMLElement>('.tile') ?? el;
  /** Leave only one tile in the Tab order: `on`, or the one that was, or the first. */
  const rove = (on?: HTMLElement) => {
    const all = tiles();
    const at = on ?? all.find((t) => t.dataset['key'] === current.current) ?? all[0];
    for (const t of all) {
      t.tabIndex = t === at ? 0 : -1;
      const second = t.parentElement!.querySelector<HTMLElement>(':scope > .tilebox__pick');
      if (second) second.tabIndex = t.tabIndex;
    }
    current.current = at?.dataset['key'];
  };
  useLayoutEffect(() => rove());
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const all = tiles();
    const index = all.indexOf(tileOf(e.target as HTMLElement));
    // As many as share the first row.
    const wrap = all.findIndex((t) => top(t) !== top(all[0]!));
    const next = nextIndex(e.key, index, all.length, wrap < 0 ? all.length : wrap);
    if (index < 0 || next === null) return;
    e.preventDefault();
    all[next]!.focus();
  };
  return (
    <div
      className="grid"
      ref={ref}
      onFocus={(e) => rove(tileOf(e.target as HTMLElement))}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}
