import { join } from 'node:path';
import { app } from 'electron';
import log from 'electron-log/main';
import { redactValue } from './redact';
import { rotateLogs } from './rotate';

export const LOG_MAX_BYTES = 2 * 1024 * 1024;
export const LOG_KEEP_FILES = 5;

export function logsDir(): string {
  return join(app.getPath('userData'), 'logs');
}

export function logFile(): string {
  return join(logsDir(), 'main.log');
}

/** Configure electron-log: file in userData/logs, 5 x 2 MB rotation, secrets scrubbed. */
export function initLogging(): typeof log {
  log.transports.file.resolvePathFn = () => logFile();
  log.transports.file.maxSize = LOG_MAX_BYTES;
  log.transports.file.archiveLogFn = (file) => rotateLogs(file.path, LOG_KEEP_FILES);
  log.transports.console.level = app.isPackaged ? false : 'debug';
  log.hooks.push((message) => ({ ...message, data: message.data.map(redactValue) }));
  log.errorHandler.startCatching();
  return log;
}

export { log };
