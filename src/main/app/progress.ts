import type { SyncProgressView } from '@shared/ipc';

/**
 * A load that carries on, after a nudge or a pulled card, plans only what is left. Count it from
 * where the one before got to (`from`), so that nothing on screen goes backwards. `last` is what
 * is on screen now, and `next` what the engine says.
 */
export function onward(
  from: SyncProgressView,
  last: SyncProgressView,
  next: SyncProgressView,
): SyncProgressView {
  const { phase, current, fetchedBytes } = next;
  // Songs may be done with, and only chapters left: the counts are still of both.
  const what =
    last.what && next.what && last.what !== next.what ? 'both' : (next.what ?? last.what);
  // Nothing is planned yet: the counts stay as they were.
  if (!next.filesTotal)
    return {
      ...last,
      phase,
      current,
      fetchedBytes,
      what,
      fraction: next.fraction ?? last.fraction,
    };
  const before = Math.max(0, from.filesTotal - next.filesTotal);
  const filesTotal = before + next.filesTotal;
  const filesDone = Math.min(filesTotal, Math.max(last.filesDone, before + next.filesDone));
  const start = from.fraction ?? 0;
  const fraction = Math.max(last.fraction ?? 0, start + (1 - start) * (next.fraction ?? 0));
  return { phase, current, fetchedBytes, filesDone, filesTotal, what, fraction };
}
