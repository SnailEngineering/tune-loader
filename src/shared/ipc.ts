/**
 * The typed contract between the renderer and main (PLAN §3.1).
 * The renderer only ever sees `window.api`, which implements `TuneLoaderApi`.
 */

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  arch: string;
}

export const LogLevels = ['error', 'warn', 'info', 'debug'] as const;
export type LogLevel = (typeof LogLevels)[number];

export interface TuneLoaderApi {
  ping(message: string): Promise<string>;
  appInfo(): Promise<AppInfo>;
  /** Forward a renderer log line to the main log file. */
  log(level: LogLevel, message: string): Promise<void>;
}

/** IPC channel names, one per `TuneLoaderApi` method. */
export const IpcChannels = {
  ping: 'app:ping',
  appInfo: 'app:info',
  log: 'app:log',
} as const satisfies Record<keyof TuneLoaderApi, string>;

export type IpcChannel = (typeof IpcChannels)[keyof typeof IpcChannels];
