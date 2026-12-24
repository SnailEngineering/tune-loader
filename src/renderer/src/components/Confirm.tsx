import { useState } from 'react';

/**
 * A button that asks before it acts: it is replaced by the question and two buttons, with the
 * safe one focused. Escape is the safe one too.
 */
export function Confirm({
  label,
  question,
  yes,
  no,
  onYes,
}: {
  label: string;
  question: string;
  yes: string;
  no: string;
  onYes: () => unknown;
}) {
  const [step, setStep] = useState<'idle' | 'asking' | 'kept' | 'doing'>('idle');
  if (step === 'idle' || step === 'kept')
    return (
      <button
        className="button button--ghost button--small"
        autoFocus={step === 'kept'}
        onClick={() => setStep('asking')}
      >
        {label}
      </button>
    );
  return (
    <div
      className="row confirm"
      role="group"
      aria-label={question}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        setStep('kept');
      }}
    >
      <span>{question}</span>
      <button
        className="button button--small"
        disabled={step === 'doing'}
        onClick={async () => {
          setStep('doing');
          try {
            await onYes();
          } finally {
            setStep('idle');
          }
        }}
      >
        {yes}
      </button>
      <button
        className="button button--ghost button--small"
        autoFocus
        disabled={step === 'doing'}
        onClick={() => setStep('kept')}
      >
        {no}
      </button>
    </div>
  );
}
