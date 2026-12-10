import type { AppInfo } from '@shared/ipc';
import { IpcChannels } from '@shared/ipc';

/** Minimal surface of `ipcMain` we use, so handlers can be tested without Electron. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export interface HandlerDeps {
  appInfo: () => AppInfo;
}

export function ping(message: unknown): string {
  if (typeof message !== 'string' || message.length > 200) {
    throw new TypeError('ping expects a short string');
  }
  return `pong: ${message}`;
}

export function registerIpcHandlers(ipc: IpcMainLike, deps: HandlerDeps): void {
  ipc.handle(IpcChannels.ping, (_event, message) => ping(message));
  ipc.handle(IpcChannels.appInfo, () => deps.appInfo());
}
