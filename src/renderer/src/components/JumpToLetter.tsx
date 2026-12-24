import { useEffect, useState } from 'react';
import { LETTERS, letterOf } from '../grid';
import { find, settle } from '../place';
import { Modal } from './Modal';

/** "A–Z" for a long list: big letters that go to the first name under each. */
export function JumpToLetter({ items }: { items: { key: string; sortName: string }[] }) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<{ key: string } | null>(null);
  const first = new Map<string, string>();
  if (open)
    for (const item of items) {
      const letter = letterOf(item.sortName);
      if (!first.has(letter)) first.set(letter, item.key);
    }
  // After the dialog has gone and given the focus back to its button.
  useEffect(() => {
    const el = target && find(target.key);
    if (!el) return;
    el.focus({ preventScroll: true });
    settle(el, document.querySelector('.topbar')!.getBoundingClientRect().bottom + 12);
  }, [target]);
  return (
    <>
      <button className="button azbutton" onClick={() => setOpen(true)}>
        A–Z
      </button>
      {open && (
        <Modal label="Jump to a letter" onClose={() => setOpen(false)}>
          <div className="picker">
            <h3>Jump to a letter</h3>
            <div className="letters">
              {LETTERS.map((letter) => (
                <button
                  key={letter}
                  className="letter"
                  disabled={!first.has(letter)}
                  onClick={() => {
                    setOpen(false);
                    setTarget({ key: first.get(letter)! });
                  }}
                >
                  {letter}
                </button>
              ))}
            </div>
            <button className="link" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
