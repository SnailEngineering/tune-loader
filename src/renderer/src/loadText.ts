import type { ErrorCode, FailedSong, SyncOutcome, SyncProgressView } from '@shared/ipc';
import { parentMessage } from './api';
import { count, size } from './words';

const MOST_NAMED = 5;

/** For the end of a load: which songs didn't make it. */
export function couldNotCopy(failed: FailedSong[]): string {
  const names = failed.slice(0, MOST_NAMED).map((f) => f.title);
  const more = failed.length - names.length;
  const last = more ? `${more} more` : names.pop()!;
  const list = names.length ? `${names.join(', ')} and ${last}` : last;
  return `Couldn't copy: ${list}. You can try again from My card.`;
}

const REASONS: Partial<Record<ErrorCode, string>> = {
  'no-converter': "ffmpeg isn't installed",
  'convert-failed': "couldn't be converted",
  'not-found': 'not on the server any more',
  forbidden: 'this account may not download it',
  'in-the-way': 'another file is in the way on the card',
  damaged: "the card didn't keep it",
};

export function failedReason(code: ErrorCode | undefined): string {
  return (code && REASONS[code]) ?? "the download didn't work";
}

function problem(outcome: SyncOutcome): string {
  if (outcome.status === 'card-bad')
    return `the card lost ${count(outcome.failed.length, 'song')} right after copying. Use another card.`;
  if ('failed' in outcome && outcome.failed.length)
    return `${count(outcome.failed.length, 'song')} couldn't be copied.`;
  switch (outcome.status) {
    case 'done':
      return 'all fine.';
    case 'card-full':
      return 'the card got full.';
    case 'too-big':
      return "it didn't fit on the card.";
    case 'cancelled':
      return 'it was stopped.';
    case 'card-lost':
      return 'the card came out before it was finished.';
    case 'card-failing':
      return "the card isn't working.";
    case 'server-lost':
    case 'error':
      if (outcome.error.code === 'unauthorized')
        return "the server no longer accepts this kid's sign-in.";
      return outcome.status === 'error'
        ? parentMessage(outcome.error)
        : 'the music server stopped answering.';
  }
}

export function lastLoadSummary(outcome: SyncOutcome | null): string {
  return outcome
    ? `Last load: ${problem(outcome)}`
    : 'Nothing has been loaded since Tune Loader started.';
}

/** Under the bar while loading: how many songs, and what is being fetched just now. */
export function progressLines(p: SyncProgressView): string[] {
  if (!p.filesTotal) return [];
  const lines = [`${p.filesDone} of ${count(p.filesTotal, 'song')}`];
  if (p.phase === 'downloading' && p.filesDone < p.filesTotal) {
    // Only worth saying where the wait is long.
    const bytes = p.fetchedBytes ?? 0;
    const soFar = bytes > 20e6 ? ` · ${size(bytes)} so far` : '';
    lines.push(`Getting song ${p.filesDone + 1} ready${soFar}`);
  }
  return lines;
}
