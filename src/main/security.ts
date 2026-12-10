import type { BrowserWindow, Session } from 'electron';

/**
 * Hardening applied to every window and session (PLAN §3.1, Phase 0 "Security baseline").
 * - no permission prompts (camera, mic, notifications...) are ever granted
 * - no navigation away from the app, no new windows
 */
export function hardenSession(session: Session): void {
  session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
}

export function hardenWindow(win: BrowserWindow, allowedOrigin: string | null): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, allowedOrigin)) event.preventDefault();
  });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
}

/** In dev the renderer is served from the Vite dev server; in production from file://. */
export function isAllowedNavigation(url: string, allowedOrigin: string | null): boolean {
  try {
    const target = new URL(url);
    if (allowedOrigin) return target.origin === new URL(allowedOrigin).origin;
    return target.protocol === 'file:';
  } catch {
    return false;
  }
}
