import type { SyncOutcome, SyncProgressView } from '@shared/ipc';

/**
 * A load outside the window: a bar on the app's icon while it runs, and a notification when it
 * ends with nobody looking (another app in front, or the window closed on a Mac).
 */

export interface News {
  title: string;
  body: string;
}

/** What to say about how a load ended; null when the person who ended it is there already. */
export function newsOf(outcome: SyncOutcome, name?: string): News | null {
  const card = name ? `${name}'s card` : 'The card';
  switch (outcome.status) {
    case 'done':
      return outcome.failed.length
        ? { title: 'Mostly done!', body: `${card} is loaded, but some songs couldn't be copied.` }
        : { title: 'All done!', body: `${card} is loaded.` };
    case 'cancelled':
      return null;
    case 'card-lost':
      return {
        title: name ? `Put ${name}'s card back in` : 'Put the card back in',
        body: 'It came out before loading was finished.',
      };
    case 'card-full':
      return { title: `${card} got full`, body: 'Take something off to make room.' };
    case 'too-big':
      return { title: "That won't fit", body: `${card} needs more room. Take something off.` };
    case 'card-bad':
    case 'card-failing':
      return { title: `${card} isn't working`, body: 'Ask a grown-up to look at it.' };
    case 'server-lost':
      return outcome.error.code === 'unauthorized'
        ? { title: 'Loading stopped', body: 'Ask a grown-up to sign you in again.' }
        : {
            title: 'Loading stopped',
            body: `The ${outcome.what === 'books' ? 'audiobook' : 'music'} computer stopped answering.`,
          };
    case 'error':
      return { title: 'Loading stopped', body: 'Open Tune Loader to see what happened.' };
  }
}

export interface LoadNewsDeps {
  /** Someone has the window in front of them. */
  watched: () => boolean;
  /** Fill the bar on the app's icon, 0 to 1; null takes it away. */
  bar: (fraction: number | null) => void;
  /** Show a notification; the function returned takes it away again. */
  show: (news: News) => () => void;
}

export function loadNews(deps: LoadNewsDeps) {
  let takeAway: (() => void) | null = null;
  /** Old news: someone came to look, or loading goes on. */
  const seen = () => {
    takeAway?.();
    takeAway = null;
  };
  return {
    seen,
    progress(p: SyncProgressView): void {
      seen();
      deps.bar(p.fraction ?? 0);
    },
    finished(outcome: SyncOutcome, name?: string): void {
      seen();
      deps.bar(null);
      const news = newsOf(outcome, name);
      if (news && !deps.watched()) takeAway = deps.show(news);
    },
  };
}
