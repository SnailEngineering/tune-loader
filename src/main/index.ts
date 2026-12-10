import { hostname } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, net, protocol, session } from 'electron';
import { AppServices, imagesDir } from './app/services';
import { registerIpcHandlers } from './ipc/handlers';
import type { FetchLike } from './jellyfin/client';
import { ImageCache, parseCoverUrl } from './library/imageCache';
import { initLogging } from './logging';
import { hardenSession, hardenWindow } from './security';
import { electronCipher } from './storage/electronCipher';
import { SecretStore } from './storage/secretStore';
import { SettingsStore } from './storage/settingsStore';

const devServerUrl = process.env['ELECTRON_RENDERER_URL'] || null;

// Tests and side-by-side dev profiles can point userData somewhere disposable.
const userDataOverride = process.env['TUNE_LOADER_USER_DATA'];
if (userDataOverride) app.setPath('userData', userDataOverride);

// Cover art is served by main so Jellyfin tokens never reach the renderer (PLAN §3.1).
protocol.registerSchemesAsPrivileged([
  { scheme: 'jfimg', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

/** Chromium's network stack: uses the OS / NSS certificate store (PLAN Q3). */
const netFetch: FetchLike = (input, init) =>
  net.fetch(input instanceof URL ? input.toString() : input, init);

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

async function start(): Promise<BrowserWindow> {
  const log = initLogging();
  log.info(`Tune Loader ${app.getVersion()} starting on ${process.platform}/${process.arch}`);
  const rendererLog = log.scope('renderer');
  hardenSession(session.defaultSession);

  const userData = app.getPath('userData');
  const settings = new SettingsStore(join(userData, 'settings.json'));
  const loaded = await settings.load();
  if (loaded.recoveredFrom !== 'primary') log.warn(`settings loaded from ${loaded.recoveredFrom}`);
  if (loaded.recoveredFrom === 'defaults') await settings.update(() => undefined); // persist deviceId

  const cipher = await electronCipher();
  if (cipher.mode !== 'os') log.warn(`token storage is ${cipher.mode} (no OS keychain available)`);
  const secrets = new SecretStore(join(userData, 'secrets.json'), cipher);
  await secrets.load();

  const services = new AppServices({
    settings,
    secrets,
    fetch: netFetch,
    cacheRoot: join(userData, 'cache', 'library'),
    deviceId: settings.get().deviceId,
    deviceName: hostname(),
    appVersion: app.getVersion(),
    log: (level, message) => log[level](message),
  });

  const images = new ImageCache(imagesDir(userData));
  void images.prune().catch((err) => log.warn('image cache prune failed', err));
  session.defaultSession.protocol.handle('jfimg', async (request) => {
    const parsed = parseCoverUrl(request.url);
    if (!parsed) return new Response(null, { status: 400 });
    const key = images.key(parsed.itemId, parsed.tag, parsed.size);
    const hit = await images.get(key);
    if (hit)
      return new Response(new Uint8Array(hit.bytes), {
        headers: { 'content-type': hit.contentType },
      });
    try {
      const res = await services.fetchCover(parsed.itemId, parsed.tag, parsed.size);
      const bytes = Buffer.from(await res.arrayBuffer());
      const type = res.headers.get('content-type') ?? 'image/jpeg';
      await images.put(key, bytes, type);
      return new Response(new Uint8Array(bytes), { headers: { 'content-type': type } });
    } catch {
      return new Response(null, { status: 404 });
    }
  });

  registerIpcHandlers(ipcMain, {
    appInfo: () => ({
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
    }),
    log: (level, message) => rendererLog[level](message),
    logMain: (level, message) => log[level](message),
    services,
  });
  return createMainWindow();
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

  void app.whenReady().then(async () => {
    mainWindow = await start();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
