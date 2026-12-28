import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ParentStatusView } from '@shared/ipc';
import { Confirm } from '../components/Confirm';
import { count } from '../words';
import { api, isAppError, parentMessage, unwrap } from '../api';
import { onLocked } from '../pinAgain';

const why = (err: unknown) => (isAppError(err) ? parentMessage(err) : String(err));

/** Big-button number pad for the grown-ups PIN; also takes typing (digits, Backspace, Enter). */
export function PinPad({
  title,
  hint,
  error,
  notice,
  disabled = false,
  onSubmit,
  onCancel,
}: {
  title: string;
  hint?: string;
  error?: string | null;
  /** Shown in place of the error. */
  notice?: ReactNode;
  disabled?: boolean;
  onSubmit: (pin: string) => void;
  onCancel?: () => void;
}) {
  const [pin, setPin] = useState('');
  const pad = useRef<HTMLElement>(null);
  const press = (k: string) => {
    if (disabled) return;
    if (k === '⌫') setPin((p) => p.slice(0, -1));
    else if (k === 'OK') {
      if (pin.length >= 4) {
        onSubmit(pin);
        setPin('');
      }
    } else setPin((p) => (p.length < 8 ? p + k : p));
  };
  // Listening as soon as the pad shows: a digit typed right away counts.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Another pad is over this one.
      if (pad.current?.closest('[inert]')) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('⌫');
      else if (e.key === 'Enter') press('OK');
      else if (e.key === 'Escape') onCancel?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <main ref={pad} className="panel panel--center pinpad">
      <h1>{title}</h1>
      {hint && <p className="muted">{hint}</p>}
      <div className="pinpad__dots" aria-label={`${count(pin.length, 'digit')} entered`}>
        {Array.from({ length: Math.max(4, pin.length) }, (_, i) => (
          <span key={i} className={i < pin.length ? 'on' : ''} />
        ))}
      </div>
      {notice ??
        (error && (
          <p className="warning" role="alert">
            {error}
          </p>
        ))}
      <div className="pinpad__keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK'].map((k) => (
          <button
            key={k}
            className={`pinpad__key ${k === 'OK' ? 'pinpad__key--ok' : ''}`}
            disabled={disabled || (k === 'OK' && pin.length < 4)}
            aria-label={k === '⌫' ? 'Delete' : k}
            onClick={() => press(k)}
          >
            {k}
          </button>
        ))}
      </div>
      {onCancel && (
        <button className="link" onClick={onCancel}>
          Cancel
        </button>
      )}
    </main>
  );
}

/** A lockout, counting down. Only the first sentence is read out, not every second. */
function LockedOut({ ms }: { ms: number }) {
  const [end] = useState(() => Date.now() + ms);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(1, Math.ceil((end - now) / 1000));
  return (
    <p className="warning">
      <span role="alert">Too many tries.</span> Wait {count(left, 'second')}.
    </p>
  );
}

/** Shows the PIN pad until the grown-up unlocks (if a PIN is set), then the children. */
export function GrownUpsGate({
  children,
  onCancel,
}: {
  children: ReactNode;
  onCancel: () => void;
}) {
  const [status, setStatus] = useState<ParentStatusView | null>(null);
  useEffect(() => {
    void api.parentStatus().then(setStatus);
  }, []);
  if (!status) return <p className="muted panel">…</p>;
  if (status.pinSet && !status.unlocked)
    return <UnlockPad status={status} onStatus={setStatus} onCancel={onCancel} />;
  return (
    <>
      {children}
      <PinAgain />
    </>
  );
}

/** Over whatever a grown-up was doing when the unlock ran out; it carries on afterwards. */
function PinAgain() {
  const [status, setStatus] = useState<ParentStatusView | null>(null);
  const answer = useRef<(unlocked: boolean) => void>(undefined);
  const finish = (unlocked: boolean) => {
    setStatus(null);
    answer.current?.(unlocked);
  };
  useEffect(() => {
    let live = true;
    const off = onLocked(async () => {
      const now = await api.parentStatus();
      if (!live || now.unlocked) return now.unlocked;
      setStatus(now);
      return new Promise((resolve) => (answer.current = resolve));
    });
    return () => {
      live = false;
      off();
      answer.current?.(false);
    };
  }, []);
  if (!status) return null;
  return (
    <Cover>
      <UnlockPad
        status={status}
        hint="It has been a while. Enter the PIN to carry on."
        onStatus={(s) => (s.unlocked ? finish(true) : setStatus(s))}
        onCancel={() => finish(false)}
      />
    </Cover>
  );
}

/** The pad for the PIN there is, with its wrong tries and lockout. */
function UnlockPad({
  status,
  hint,
  onStatus,
  onCancel,
}: {
  status: ParentStatusView;
  hint?: string;
  onStatus: (status: ParentStatusView) => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  // Count down a lockout so the pad reopens by itself.
  useEffect(() => {
    if (!status.lockedForMs) return;
    const t = setTimeout(() => void api.parentStatus().then(onStatus), status.lockedForMs + 100);
    return () => clearTimeout(t);
  }, [status.lockedForMs]); // eslint-disable-line react-hooks/exhaustive-deps -- once per lockout
  const locked = status.lockedForMs > 0;
  return (
    <PinPad
      title="Grown-ups PIN"
      hint={hint}
      error={error}
      notice={locked ? <LockedOut key={status.lockedForMs} ms={status.lockedForMs} /> : undefined}
      disabled={locked}
      onCancel={onCancel}
      onSubmit={(pin) =>
        void unwrap(api.unlockParent(pin)).then(
          (s) => {
            setError(s.unlocked ? null : "That's not the PIN.");
            onStatus(s);
          },
          (err) => setError(why(err)),
        )
      }
    />
  );
}

/**
 * Over the whole window: inside its box on the page it would be half out of sight. Everything
 * behind, another cover too, is out of reach, for the keyboard as well.
 */
function Cover({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // Before it is painted, or what is typed could still reach a field behind.
  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const behind = ([...document.body.children] as HTMLElement[]).filter(
      (el) => el !== ref.current && !el.inert,
    );
    for (const el of behind) el.inert = true;
    return () => {
      for (const el of behind) el.inert = false;
      opener?.focus();
    };
  }, []);
  return createPortal(
    <div ref={ref} className="cover-all">
      {children}
    </div>,
    document.body,
  );
}

/** Set, change or remove the PIN from the grown-ups screen. */
export function PinSettings({
  pinSet,
  quiet = false,
  onChanged,
}: {
  pinSet: boolean;
  /** One line that offers a PIN, where the page is about other things. */
  quiet?: boolean;
  onChanged: () => void;
}) {
  const [step, setStep] = useState<'idle' | 'first' | 'again'>('idle');
  const [first, setFirst] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (step === 'first' || step === 'again')
    return (
      <Cover>
        <PinPad
          title={step === 'first' ? 'Pick a PIN (4 to 8 numbers)' : 'Type it again'}
          hint="Kids need this PIN to open the grown-ups screen."
          error={error}
          onCancel={() => {
            setStep('idle');
            setError(null);
          }}
          onSubmit={(pin) => {
            if (step === 'first') {
              setFirst(pin);
              setError(null);
              setStep('again');
            } else if (pin !== first) {
              setError("Those didn't match. Try again.");
              setStep('first');
            } else {
              void unwrap(api.setParentPin(pin)).then(
                () => {
                  setStep('idle');
                  onChanged();
                },
                (err) => setError(why(err)),
              );
            }
          }}
        />
      </Cover>
    );
  if (quiet)
    return (
      <p className="muted pinhint">
        No PIN yet: anyone can open this screen.{' '}
        <button className="link" onClick={() => setStep('first')}>
          Set a PIN
        </button>
      </p>
    );
  return (
    <div className="row">
      <button className="button button--ghost" onClick={() => setStep('first')}>
        {pinSet ? '🔒 Change PIN' : '🔒 Set a PIN'}
      </button>
      {pinSet && (
        <Confirm
          label="Remove PIN"
          question="Remove the PIN? Then anyone can open this screen."
          yes="Yes, remove"
          no="No, keep"
          onYes={() => unwrap(api.setParentPin(null)).then(onChanged, () => undefined)}
        />
      )}
      {!pinSet && <span className="muted">No PIN yet: anyone can open this screen.</span>}
    </div>
  );
}
