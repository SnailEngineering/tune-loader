import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IpcChannels,
  PushChannels,
  type CardView,
  type SyncEvent,
  type TuneLoaderApi,
  type UpdateView,
} from '@shared/ipc';

// Every request/response method is a plain invoke on its channel; main validates all input.
const invokes = Object.fromEntries(
  Object.entries(IpcChannels).map(([method, channel]) => [
    method,
    (...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
  ]),
);

const api = {
  ...invokes,
  onCardsChanged(listener: (cards: CardView[]) => void) {
    const handler = (_e: IpcRendererEvent, cards: CardView[]) => listener(cards);
    ipcRenderer.on(PushChannels.cardsChanged, handler);
    return () => ipcRenderer.removeListener(PushChannels.cardsChanged, handler);
  },
  onSyncEvent(listener: (event: SyncEvent) => void) {
    const handler = (_e: IpcRendererEvent, event: SyncEvent) => listener(event);
    ipcRenderer.on(PushChannels.sync, handler);
    return () => ipcRenderer.removeListener(PushChannels.sync, handler);
  },
  onUpdateFound(listener: (update: UpdateView) => void) {
    const handler = (_e: IpcRendererEvent, update: UpdateView) => listener(update);
    ipcRenderer.on(PushChannels.updateFound, handler);
    return () => ipcRenderer.removeListener(PushChannels.updateFound, handler);
  },
} as unknown as TuneLoaderApi;

contextBridge.exposeInMainWorld('api', api);
