import { contextBridge, ipcRenderer } from 'electron';
import { IpcChannels, type TuneLoaderApi } from '@shared/ipc';

// Every TuneLoaderApi method is a plain invoke on its channel; main validates all input.
const api = Object.fromEntries(
  Object.entries(IpcChannels).map(([method, channel]) => [
    method,
    (...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
  ]),
) as unknown as TuneLoaderApi;

contextBridge.exposeInMainWorld('api', api);
