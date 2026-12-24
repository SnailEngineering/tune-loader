import { useEffect, useState, type ReactNode } from 'react';
import type { ParentStatusView } from '@shared/ipc';
import { Confirm } from '../components/Confirm';
import { count } from '../words';
import { api, isAppError, parentMessage, unwrap } from '../api';

const why = (err: unknown) => (isAppError(err) ? parentMessage(err) : String(err));

/** Big-button number pad for the grown-ups PIN; also takes typing (digits, Backspace, Enter). */
export function PinPad({
  title,
  hint,
  error,
  disabled = false,
  onSubmit,
  onCancel,
}: {
  title: string;
  hint?: string;
  error?: string | null;
  disabled?: boolean;
  onSubmit: (pin: string) => void;
  onCancel?: () => void;
}) {
  const [pin, setPin] = useState('');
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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('⌫');
      else if (e.key === 'Enter') press('OK');
      else if (e.key === 'Escape') onCancel?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <main className="panel panel--center pinpad">
      <h1>{title}</h1>
      {hint && <p className="muted">{hint}</p>}
      <div className="pinpad__dots" aria-label={`${count(pin.length, 'digit')} entered`}>
        {Array.from({ length: Math.max(4, pin.length) }, (_, i) => (
          <span key={i} className={i < pin.length ? 'on' : ''} />
        ))}
      </div>
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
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

/** Shows the PIN pad until the grown-up unlocks (if a PIN is set), then the children. */
export function GrownUpsGate({
  children,
  onCancel,
}: {
  children: ReactNode;
  onCancel: () => void;
}) {
  const [status, setStatus] = useState<ParentStatusView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.parentStatus().then(setStatus);
  }, []);
  // Count down a lockout so the pad reopens by itself.
  useEffect(() => {
    if (!status?.lockedForMs) return;
    const t = setTimeout(() => void api.parentStatus().then(setStatus), status.lockedForMs + 100);
    return () => clearTimeout(t);
  }, [status?.lockedForMs]);
  if (!status) return <p className="muted panel">…</p>;
  if (!status.pinSet || status.unlocked) return <>{children}</>;
  const locked = status.lockedForMs > 0;
  return (
    <PinPad
      title="Grown-ups PIN"
      error={
        locked ? `Too many tries. Wait ${Math.ceil(status.lockedForMs / 1000)} seconds.` : error
      }
      disabled={locked}
      onCancel={onCancel}
      onSubmit={(pin) =>
        void unwrap(api.unlockParent(pin)).then(
          (s) => {
            setStatus(s);
            setError(s.unlocked ? null : "That's not the PIN.");
          },
          (err) => setError(why(err)),
        )
      }
    />
  );
}

/** Set, change or remove the PIN from the grown-ups screen. */
export function PinSettings({ pinSet, onChanged }: { pinSet: boolean; onChanged: () => void }) {
  const [step, setStep] = useState<'idle' | 'first' | 'again'>('idle');
  const [first, setFirst] = useState('');
  const [error, setError] = useState<string | null>(null);
  if (step === 'first' || step === 'again')
    return (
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
