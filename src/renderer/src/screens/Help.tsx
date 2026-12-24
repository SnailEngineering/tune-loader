import { useState } from 'react';
import type { LastLoad } from '@shared/ipc';
import { api, isAppError, parentMessage, unwrap } from '../api';
import { failedReason, lastLoadSummary } from '../loadText';

/** What went wrong with the last load, and the log for whatever that doesn't answer. */
export function Help({ lastLoad }: { lastLoad: LastLoad | null }) {
  const [error, setError] = useState<string | null>(null);
  const failed = lastLoad && 'failed' in lastLoad.outcome ? lastLoad.outcome.failed : [];
  return (
    <section className="section">
      <h2>Help</h2>
      <p>{lastLoadSummary(lastLoad?.outcome ?? null)}</p>
      {failed.length > 0 && (
        <ul>
          {failed.map((f, i) => (
            <li key={i}>
              {f.title} ({f.album}): {failedReason(f.code)}
            </li>
          ))}
        </ul>
      )}
      <button
        className="button button--ghost"
        onClick={() => {
          setError(null);
          void unwrap(api.openLog()).catch((err: unknown) =>
            setError(isAppError(err) ? parentMessage(err) : String(err)),
          );
        }}
      >
        Open the log
      </button>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
