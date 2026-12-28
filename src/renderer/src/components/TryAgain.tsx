import { useLayoutEffect, useRef, useState } from 'react';
import { Spinner } from './icons';

/** Long enough to see that something was tried. */
const LEAST_MS = 600;

/** Asks again. It goes away with the trouble it is about, leaving the focus on the page. */
export function TryAgain({ onTry }: { onTry: () => Promise<unknown> }) {
  const button = useRef<HTMLButtonElement>(null);
  const [trying, setTrying] = useState(false);
  useLayoutEffect(() => {
    const el = button.current;
    return () => {
      if (el !== document.activeElement) return;
      const to = document.querySelector<HTMLElement>('.content h2, .tab--on');
      to?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <button
      ref={button}
      className="button button--ghost button--small"
      aria-disabled={trying || undefined}
      onClick={() => {
        if (trying) return;
        setTrying(true);
        const wait = new Promise((r) => setTimeout(r, LEAST_MS));
        void Promise.all([onTry(), wait]).finally(() => setTrying(false));
      }}
    >
      {trying ? (
        <>
          <Spinner /> Trying…
        </>
      ) : (
        'Try again'
      )}
    </button>
  );
}
