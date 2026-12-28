import { rm } from 'node:fs/promises';
import { hostname } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  session,
  shell,
} from 'electron';
import { PushChannels } from '@shared/ipc';
import { cardGone } from './app/cardGone';
import { loadNews, type News } from './app/loadNews';
import { quitGuard } from './app/quitGuard';
import { AppServices, imagesDir, toAppError } from './app/services';
import { ParentLock } from './app/parentLock';
import { runSmokeTest } from './app/smokeTest';
import { checkForUpdate, UpdateWatcher } from './app/updates';
import { SyncController } from './app/syncController';
import { windowRescue } from './app/windowRescue';
import { CardStore } from './cards/cardStore';
import { FfmpegConverter, ffmpegCandidates } from './convert/ffmpeg';
import { FakeDeviceProvider } from './devices/adapters/fake';
import { LinuxDeviceProvider } from './devices/adapters/linux';
import { MacDeviceProvider } from './devices/adapters/macos';
import { WindowsDeviceProvider } from './devices/adapters/windows';
import { MusicDrives, musicDriveSettings } from './devices/musicDrives';
import { StillOpenError, type DeviceProvider } from './devices/types';
import { DeviceWatcher } from './devices/watcher';
import { registerIpcHandlers } from './ipc/handlers';
import { CoverFinder, type ImageEncoder } from './library/coverFinder';
import { ImageCache, parseCoverUrl } from './library/imageCache';
import { servePreview } from './library/preview';
import { initLogging, log, logFile } from './logging';
import type { FetchLike } from './net/fetch';
import { hardenSession, hardenWindow } from './security';
import { electronCipher } from './storage/electronCipher';
import { SecretStore } from './storage/secretStore';
import { SettingsStore } from './storage/settingsStore';

const devServerUrl = process.env['ELECTRON_RENDERER_URL'] || null;
const smokeTest = process.argv.includes('--smoke-test');

// Tests and side-by-side dev profiles can point userData somewhere disposable.
const userDataOverride = process.env['TUNE_LOADER_USER_DATA'];
if (userDataOverride) app.setPath('userData', userDataOverride);

// Tests run without a window on screen, a Dock icon or taking the keyboard away from anyone.
const hidden = process.env['TUNE_LOADER_TEST_HIDDEN'] === '1';
if (hidden && process.platform === 'darwin') app.setActivationPolicy('prohibited');
/** A test run, with or without windows on screen: it never shows a notification. */
const testing = process.env['TUNE_LOADER_TEST_HIDDEN'] !== undefined;

// Windows shows notifications only for an app it knows: `appId` in electron-builder.yml.
if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId('app.tuneloader.desktop');

// Cover art is served by main so server tokens never reach the renderer (PLAN §3.1).
protocol.registerSchemesAsPrivileged([
  { scheme: 'jfimg', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // Song previews: `stream` lets <audio> seek with Range requests.
  {
    scheme: 'jfaudio',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

/** Fake cards (dev/tests) win; otherwise the OS adapter. */
/** Tests on macOS disk images: '1' allows them, 'only' also hides every real card. */
const diskImages = app.isPackaged ? undefined : process.env['TUNE_LOADER_ALLOW_DISK_IMAGES'];

function deviceProvider(): DeviceProvider {
  const fake = FakeDeviceProvider.fromEnv(
    process.env['OFFLINE_SYNCER_FAKE_DEVICES'],
    delimiter,
    process.env['OFFLINE_SYNCER_FAKE_CAPACITY'],
    process.env['OFFLINE_SYNCER_FAKE_VOLUMES'],
  );
  if (fake) return fake;
  if (process.platform === 'darwin') {
    const mac = new MacDeviceProvider();
    if (diskImages !== 'only') return mac;
    return {
      name: mac.name,
      list: async () => (await mac.list()).filter((v) => v.virtual),
      remount: (v) => mac.remount(v),
      eject: (v) => mac.eject(v),
    };
  }
  if (process.platform === 'linux') return new LinuxDeviceProvider();
  if (process.platform === 'win32') return new WindowsDeviceProvider();
  return { name: 'none', list: async () => [], eject: async () => {} };
}

/** Chromium's network stack: uses the OS / NSS certificate store (PLAN Q3). */
const netFetch: FetchLike = (input, init) =>
  net.fetch(input instanceof URL ? input.toString() : input, init);

/** Shrink covers with Chromium's decoder. Its JPEGs are baseline, which every player can read. */
const encodeImage: ImageEncoder = (bytes, size, quality) => {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const longest = Math.max(width, height);
  if (longest <= size) return image.toJPEG(quality);
  const scale = size / longest;
  return image
    .resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      quality: 'best',
    })
    .toJPEG(quality);
};

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    show: false,
    // Matches --bg in styles.css, so opening in the dark doesn't flash white.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1916' : '#fff8e7',
    title: 'Tune Loader',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: !hidden,
    },
  });
  hardenWindow(win, devServerUrl);
  if (!hidden) win.once('ready-to-show', () => win.show());

  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    // Tests can break the renderer on purpose to prove --smoke-test fails (dev builds only).
    const broken = !app.isPackaged && process.env['TUNE_LOADER_TEST_BREAK_RENDERER'] === '1';
    void win.loadFile(
      join(import.meta.dirname, broken ? '../renderer/missing.html' : '../renderer/index.html'),
    );
  }
  return win;
}

let mainWindow: BrowserWindow | null = null;
let onNewWindow: (win: BrowserWindow) => void = () => {};

/** The window, if there is one that can still be used: 'closed' may come after it can't. */
const currentWindow = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);

/** Dev/test only: answers the question about quitting during a load. */
const testAnswer = app.isPackaged ? undefined : process.env['TUNE_LOADER_TEST_QUIT_ANSWER'];

async function askToStop(): Promise<boolean> {
  if (testAnswer) return testAnswer === 'quit';
  const opts: Electron.MessageBoxOptions = {
    type: 'question',
    message: 'Music is still loading',
    detail: 'Songs that are already on the card stay there. You can finish later.',
    buttons: ['Keep loading', 'Stop and quit'],
    defaultId: 0,
    cancelId: 0,
  };
  const win = currentWindow();
  const { response } = await (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts));
  return response === 1;
}

/** The window keeps crashing: true to open it once more, false to quit. */
async function askToReopen(): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: 'error',
    message: 'Tune Loader keeps having trouble',
    detail: 'Try once more, or quit and ask a grown-up to look at it.',
    buttons: ['Try again', 'Quit'],
    defaultId: 0,
    cancelId: 0,
  });
  return response === 0;
}

/** Bring the window forward, making one if there is none (on a Mac it can be closed). */
function openWindow(): BrowserWindow {
  const open = currentWindow();
  if (open) {
    if (open.isMinimized()) open.restore();
    if (!hidden) open.focus();
    return open;
  }
  const win = createMainWindow();
  const forget = () => {
    if (mainWindow === win) mainWindow = null;
  };
  win.on('closed', forget);
  // Nothing stops a window from closing on a Mac, and the app can be opened again before it has.
  if (process.platform === 'darwin')
    win.on('close', () => {
      win.setProgressBar(-1); // the Dock would keep showing it
      forget();
    });
  onNewWindow(win);
  return (mainWindow = win);
}

/** Show a notification; the function returned takes it away again. */
function notify({ title, body }: News): () => void {
  log.info(`notification: ${title} ${body}`);
  if (testing) return () => {};
  // An app that isn't signed, or may not notify, shows none on a Mac: the icon asks as well.
  const win = currentWindow();
  if (process.platform === 'darwin') app.dock?.bounce('informational');
  else win?.flashFrame(true);
  const note = Notification.isSupported() ? new Notification({ title, body }) : null;
  note?.on('click', () => void openWindow());
  note?.on('failed', (_e, error) => log.warn(`could not show a notification: ${error}`));
  note?.show();
  return () => {
    note?.close();
    if (process.platform !== 'darwin' && win && !win.isDestroyed()) win.flashFrame(false);
  };
}

/** Tell every window. Never throws: there may be none, and one may be on its way out. */
function send(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    } catch {
      // gone
    }
  }
}

async function start(): Promise<void> {
  initLogging();
  log.info(`Tune Loader ${app.getVersion()} starting on ${process.platform}/${process.arch}`);
  const rendererLog = log.scope('renderer');
  hardenSession(session.defaultSession);

  const userData = app.getPath('userData');
  const settings = new SettingsStore(join(userData, 'settings.json'));
  const loaded = await settings.load();
  if (loaded.recoveredFrom === 'missing')
    await settings.update(() => undefined); // persist deviceId
  // Unreadable settings are left as they are until a grown-up starts over: it may be the disk.
  else if (loaded.recoveredFrom !== 'primary') log.warn(`settings: ${loaded.recoveredFrom}`);

  // Drives the page's prefers-color-scheme and the title bar.
  nativeTheme.themeSource = settings.get().ui.theme;

  const cipher = await electronCipher();
  if (cipher.mode !== 'os') log.warn(`token storage is ${cipher.mode} (no OS keychain available)`);
  const secrets = new SecretStore(join(userData, 'secrets.json'), cipher);
  if ((await secrets.load()) === 'unreadable')
    log.warn('sign-ins could not be read: everyone has to sign in again');

  // Staging lives on disk (on a Pi, /tmp may be RAM). Leftovers from a crash are useless.
  const stagingRoot = join(userData, 'staging');
  await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
  await rm(join(userData, 'cache', 'library', 'converting'), {
    recursive: true,
    force: true,
  }).catch(() => undefined);
  const provider = deviceProvider();
  const cardStore = new CardStore(
    join(userData, 'cards'),
    app.getVersion(),
    undefined,
    (level, message) => log[level](message),
  );
  // Dev only: let hdiutil FAT images act as cards (never in a packaged app).
  const allowVirtual = diskImages === '1' || diskImages === 'only';
  const music = new MusicDrives({
    ...musicDriveSettings(settings),
    log: (level, message) => log[level](message),
  });
  // eslint-disable-next-line prefer-const -- assigned after services, which the watcher needs
  let services: AppServices;
  const watcher = new DeviceWatcher({
    provider,
    // PowerShell takes a while to start: poll Windows less often (PLAN §3.5).
    intervalMs: provider.name === 'windows' ? 5000 : 2000,
    safety: async (volumes) => ({
      maxEligibleBytes: settings.get().drives.maxEligibleBytes,
      trustedVolumeIds: settings.get().drives.trustedVolumeIds,
      appPaths: [dirname(app.getPath('exe')), app.getAppPath(), userData],
      allowVirtual,
      holdsMusic: await music.check(volumes),
    }),
    inspect: (mount) => cardStore.inspect(mount),
    restorable: (mount, volume, found) => cardStore.restorable(mount, volume, found),
    matchProfile: (owner) => services.matchProfile(owner),
    onChange: (cards) => {
      log.info(
        `cards: ${cards.map((c) => `${c.label}${c.cardId ? `(${c.owner?.name})` : ''}`).join(', ') || 'none'}`,
      );
      services.onCardsChanged(cards);
      send(PushChannels.cardsChanged, cards);
    },
    onError: (err) => log.warn('device poll failed', err),
  });
  const covers = new CoverFinder(netFetch, encodeImage);
  const converter = new FfmpegConverter(
    ffmpegCandidates({
      env: process.env,
      platform: process.platform,
      resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
    }),
  );
  const news = loadNews({
    watched: () => currentWindow()?.isFocused() ?? false,
    bar: (fraction) => currentWindow()?.setProgressBar(fraction ?? -1),
    show: notify,
  });
  const sync = new SyncController({
    cards: cardStore,
    cardGone: (volumeId, mountPoint) => cardGone(watcher, volumeId, mountPoint),
    forget:
      provider.remount &&
      (async (volumeId) => {
        const volume = watcher.volume(volumeId);
        if (!volume) throw Object.assign(new Error('the card is not there'), { code: 'ENODEV' });
        // Something may be looking at the card for a moment (Spotlight, a file window).
        for (let left = 3; ;) {
          try {
            await watcher.hold(() => provider.remount!(volume));
            return true;
          } catch (err) {
            if (!(err instanceof StillOpenError)) throw err;
            log.warn(`could not close the card to check it: ${err.message}`);
            if (!--left) return false;
            await new Promise((r) => setTimeout(r, 1500));
          }
        }
      }),
    keepAwake: () => {
      const id = powerSaveBlocker.start('prevent-app-suspension');
      return () => powerSaveBlocker.stop(id);
    },
    stagingRoot,
    push: (event) => {
      send(PushChannels.sync, event);
      if (event.type === 'progress') news.progress(event.progress);
    },
    log: (level, message) => log[level](message),
    player: () => settings.get().player,
    toError: toAppError,
    findCover: (mb, px, quality, signal) => covers.find(mb, px, quality, signal),
    copyDelayMs: app.isPackaged
      ? undefined
      : Number(process.env['TUNE_LOADER_TEST_COPY_DELAY_MS']) || undefined,
  });
  sync.onFinished((outcome, card) => news.finished(outcome, card.owner?.name));
  const guard = quitGuard({
    loading: () => sync.isRunning(),
    ask: askToStop,
    stop: () => {
      sync.cancel();
      return sync.stopped();
    },
    quit: () => app.quit(),
  });
  services = new AppServices({
    parent: new ParentLock(
      () => settings.get().pin,
      async (pin) => {
        await settings.update((s) => {
          s.pin = pin;
        });
      },
    ),
    settings,
    applyTheme: (theme) => {
      nativeTheme.themeSource = theme;
    },
    secrets,
    fetch: netFetch,
    cacheRoot: join(userData, 'cache', 'library'),
    playlistRoot: join(userData, 'playlists'),
    converter,
    encodeImage,
    covers,
    pickFolder: async () => {
      const opts: Electron.OpenDialogOptions = {
        title: 'Pick your music folder',
        properties: ['openDirectory'],
      };
      const win = currentWindow();
      const r = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    openExternal: (url) => shell.openExternal(url),
    openLog: async () => {
      // Never open anything on the screen of a test run.
      if (hidden) return;
      const problem = await shell.openPath(logFile());
      if (problem) throw new Error(problem);
    },
    deviceId: settings.get().deviceId,
    deviceName: hostname(),
    appVersion: app.getVersion(),
    log: (level, message) => log[level](message),
    devices: { watcher, provider, cards: cardStore, music },
    sync,
  });
  log.info(`device provider: ${provider.name}${allowVirtual ? ' (disk images allowed)' : ''}`);

  const images = new ImageCache(imagesDir(userData));
  void images.prune().catch((err) => log.warn('image cache prune failed', err));
  session.defaultSession.protocol.handle('jfaudio', (request) =>
    servePreview(request, (id, range, signal) => services.fetchPreview(id, range, signal)),
  );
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

  const updates = new UpdateWatcher(
    () =>
      checkForUpdate({
        fetch: netFetch,
        current: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        appImage: Boolean(process.env['APPIMAGE']),
        url: app.isPackaged ? undefined : process.env['TUNE_LOADER_TEST_RELEASES_URL'] || undefined,
      }),
    (level, message) => log[level](message),
    (url) => shell.openExternal(url),
    (update) => send(PushChannels.updateFound, update),
  );
  // Packaged builds only (dev builds are always "0.0.1"); TUNE_LOADER_NO_UPDATE_CHECK=1 opts out.
  const checkUpdates =
    (app.isPackaged || process.env['TUNE_LOADER_UPDATE_CHECK'] === '1') &&
    process.env['TUNE_LOADER_NO_UPDATE_CHECK'] !== '1' &&
    !smokeTest;

  registerIpcHandlers(ipcMain, {
    updates,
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
  onNewWindow = (win) => {
    win.on('focus', () => news.seen());
    // A page starts at the kids' screens, whatever was open in the one before it.
    win.webContents.on('did-navigate', () => void services.lockParent());
    const rescue = windowRescue({
      reload: () => {
        if (!win.isDestroyed()) win.webContents.reload();
      },
      ask: askToReopen,
      quit: () => app.quit(),
      log: (message) => log.error(message),
    });
    win.webContents.on('render-process-gone', (_e, details) => {
      // Not from in here: the page is still being taken down.
      if (!smokeTest) setImmediate(() => void rescue(details));
    });
    // Tests quit without being asked, unless one is about the question.
    if (!hidden || testAnswer) {
      // Closing the window quits, except on a Mac, where the load goes on without it.
      win.on('close', (e) => {
        if (process.platform !== 'darwin' && guard.hold()) e.preventDefault();
      });
      win.on('session-end', () => guard.shutdown());
    }
  };
  const win = openWindow();
  if (smokeTest) {
    void runSmokeTest({
      rendererReady: () => rendererDrew(win),
      listCards: () => provider.list(),
      log: (level, message) => {
        log[level](message);
        (level === 'error' ? process.stderr : process.stdout).write(`${message}\n`);
      },
    }).then((code) => app.exit(code));
    return;
  }
  watcher.start();
  if (checkUpdates) updates.start();
  powerMonitor.on('shutdown', () => guard.shutdown());
  app.on('before-quit', (e) => {
    if ((!hidden || testAnswer) && guard.hold()) return e.preventDefault();
    watcher.stop();
    updates.stop();
  });
}

/** True once the page has loaded and React has put the app in #root, not a crash screen. */
async function rendererDrew(win: BrowserWindow): Promise<boolean> {
  const wc = win.webContents;
  if (wc.isLoading()) {
    const loaded = await new Promise<boolean>((resolve) => {
      wc.once('did-finish-load', () => resolve(true));
      wc.once('did-fail-load', () => resolve(false));
    });
    if (!loaded) return false;
  }
  for (let i = 0; i < 50; i++) {
    const children = (await wc
      .executeJavaScript('document.querySelectorAll("#root > :not([data-crashed])").length')
      .catch(() => 0)) as number;
    if (children > 0) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

// One Tune Loader at a time: two instances writing to one card would be bad.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Before the first window exists, start() is still on its way to making it.
  let started = false;
  app.on('second-instance', () => {
    if (started) openWindow();
  });

  void app.whenReady().then(async () => {
    await start();
    started = true;
    app.on('activate', () => void openWindow());
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
