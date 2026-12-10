import { contextBridge, ipcRenderer } from 'electron';
import { IpcChannels, type TuneLoaderApi } from '@shared/ipc';

const api: TuneLoaderApi = {
  ping: (message) => ipcRenderer.invoke(IpcChannels.ping, message),
  appInfo: () => ipcRenderer.invoke(IpcChannels.appInfo),
  log: (level, message) => ipcRenderer.invoke(IpcChannels.log, level, message),
};

contextBridge.exposeInMainWorld('api', api);
