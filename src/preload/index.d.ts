import type { TuneLoaderApi } from '../shared/ipc';

declare global {
  interface Window {
    api: TuneLoaderApi;
  }
}

export {};
