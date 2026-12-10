import type { AppInfo, LogLevel } from '@shared/ipc';
import { IpcChannels, LogLevels } from '@shared/ipc';

/** Minimal surface of `ipcMain` we use, so handlers can be tested without Electron. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export interface HandlerDeps {
  appInfo: () => AppInfo;
  log: (level: LogLevel, message: string) => void;
}

const MAX_LOG_LINE = 4000;

export function forwardLog(deps: Pick<HandlerDeps, 'log'>, level: unknown, message: unknown): void {
  const safeLevel: LogLevel = LogLevels.includes(level as LogLevel) ? (level as LogLevel) : 'info';
  const text = typeof message === 'string' ? message : JSON.stringify(message);
  deps.log(safeLevel, (text ?? '').slice(0, MAX_LOG_LINE));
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
  ipc.handle(IpcChannels.log, (_event, level, message) => forwardLog(deps, level, message));
}
