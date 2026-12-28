import { useEffect, useState } from 'react';
import type { UpdateView } from '@shared/ipc';
import { api } from './api';

/** The version a grown-up has been told about since the window opened. */
let told: string | null = null;

/** A newer Tune Loader, if there is one: found at the start, or later. */
export function useUpdate(): UpdateView | null {
  const [update, setUpdate] = useState<UpdateView | null>(null);
  useEffect(() => {
    let live = true;
    const off = api.onUpdateFound((u) => live && setUpdate(u));
    void api.updateStatus().then((u) => live && setUpdate((prev) => prev ?? u));
    return () => {
      live = false;
      off();
    };
  }, []);
  return update;
}

export const sawUpdate = (update: UpdateView | null) => {
  if (update) told = update.version;
};
export const isNews = (update: UpdateView | null) => !!update && update.version !== told;
