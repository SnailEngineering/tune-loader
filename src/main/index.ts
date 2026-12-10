import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { registerIpcHandlers } from './ipc/handlers';
import { initLogging } from './logging';
import { hardenSession, hardenWindow } from './security';

const devServerUrl = process.env['ELECTRON_RENDERER_URL'] || null;

// Tests and side-by-side dev profiles can point userData somewhere disposable.
const userDataOverride = process.env['TUNE_LOADER_USER_DATA'];
if (userDataOverride) app.setPath('userData', userDataOverride);

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    show: false,
    title: 'Tune Loader',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  hardenWindow(win, devServerUrl);
  win.once('ready-to-show', () => win.show());

  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  }
  return win;
}

// One Tune Loader at a time: two instances writing to one card would be bad.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let mainWindow: BrowserWindow | null = null;

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(() => {
    const log = initLogging();
    log.info(`Tune Loader ${app.getVersion()} starting on ${process.platform}/${process.arch}`);
    const rendererLog = log.scope('renderer');
    hardenSession(session.defaultSession);
    registerIpcHandlers(ipcMain, {
      appInfo: () => ({
        name: app.getName(),
        version: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
      }),
      log: (level, message) => rendererLog[level](message),
    });
    mainWindow = createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
