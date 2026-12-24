import { useEffect, useRef, type ReactNode } from 'react';

/**
 * A box in the middle of the window over everything else: focus stays in it, and Escape or a
 * click outside closes it. It goes away with the screen that opened it.
 */
export function Modal({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    dialog.showModal();
    return () => {
      dialog.close();
      opener?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // The browser may close it by itself; not so when it is only being opened again.
      onClose={() => !ref.current?.open && onClose()}
      // Only the dialog itself, not what is in it, is hit by a click outside the box.
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="modal__box">{children}</div>
    </dialog>
  );
}
