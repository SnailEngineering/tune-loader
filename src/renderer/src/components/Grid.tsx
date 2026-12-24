import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { nextIndex } from '../grid';

/**
 * A grid of tiles that is one stop for Tab; the arrows, Home and End move inside it. Its
 * children are buttons with a `data-key`.
 */
export function Grid({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const current = useRef<string | undefined>(undefined);
  const tiles = () => [...ref.current!.querySelectorAll<HTMLElement>(':scope > button')];
  /** Leave only one tile in the Tab order: `on`, or the one that was, or the first. */
  const rove = (on?: HTMLElement) => {
    const all = tiles();
    const at = on ?? all.find((t) => t.dataset['key'] === current.current) ?? all[0];
    for (const t of all) t.tabIndex = t === at ? 0 : -1;
    current.current = at?.dataset['key'];
  };
  useLayoutEffect(() => rove());
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const all = tiles();
    const index = all.indexOf(e.target as HTMLElement);
    // As many as share the first row.
    const wrap = all.findIndex((t) => t.offsetTop !== all[0]!.offsetTop);
    const next = nextIndex(e.key, index, all.length, wrap < 0 ? all.length : wrap);
    if (index < 0 || next === null) return;
    e.preventDefault();
    all[next]!.focus();
  };
  return (
    <div
      className="grid"
      ref={ref}
      onFocus={(e) => rove(e.target as HTMLElement)}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}
