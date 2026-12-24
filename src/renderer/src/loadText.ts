import type { ErrorCode, FailedSong, SyncOutcome } from '@shared/ipc';
import { parentMessage } from './api';

const MOST_NAMED = 5;

const songs = (n: number) => `${n} song${n === 1 ? '' : 's'}`;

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
};

export function failedReason(code: ErrorCode | undefined): string {
  return (code && REASONS[code]) ?? "the download didn't work";
}

function problem(outcome: SyncOutcome): string {
  if ('failed' in outcome && outcome.failed.length)
    return `${songs(outcome.failed.length)} couldn't be copied.`;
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
