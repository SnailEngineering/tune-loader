import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

export interface Launched {
  app: ElectronApplication;
  page: Page;
  userData: string;
  close: () => Promise<void>;
}

/** Keeps the app off the screen while testing; TUNE_LOADER_TEST_HIDDEN=0 shows it. */
export const HIDDEN = process.env['TUNE_LOADER_TEST_HIDDEN'] ?? '1';

/**
 * TUNE_LOADER_TEST_SCROLLBARS=1 shows scrollbars all the time on a Mac, as Windows, the Pi and
 * GitHub's Macs do. They take room from the page.
 */
const SCROLLBARS = process.env['TUNE_LOADER_TEST_SCROLLBARS']
  ? ['-AppleShowScrollBars', 'Always']
  : [];

/** Launch the built app with a throwaway userData dir and optional fake card dirs. */
export async function launch(
  opts: {
    userData?: string;
    keep?: boolean;
    fakeCards?: string[];
    /** Use the OS adapter with disk images allowed (macOS hdiutil tests). */
    realDevices?: boolean;
    /** Run an installed/packaged app binary instead of `electron .`. */
    executablePath?: string;
    /** Extra environment, e.g. TUNE_LOADER_TEST_COPY_DELAY_MS. */
    env?: Record<string, string>;
  } = {},
): Promise<Launched> {
  const userData = opts.userData ?? mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ELECTRON_RENDERER_URL: '',
    TUNE_LOADER_USER_DATA: userData,
    TUNE_LOADER_TEST_HIDDEN: HIDDEN,
  };
  if (opts.realDevices) {
    delete env['OFFLINE_SYNCER_FAKE_DEVICES'];
    env['TUNE_LOADER_ALLOW_DISK_IMAGES'] = 'only'; // never show a real card to a test
  } else {
    // Fake devices by default so a real card in the machine never matters.
    env['OFFLINE_SYNCER_FAKE_DEVICES'] = (opts.fakeCards ?? [join(userData, 'no-such-card')]).join(
      ':',
    );
  }
  Object.assign(env, opts.env);
  const app = await electron.launch({
    ...(opts.executablePath
      ? { executablePath: opts.executablePath }
      : { args: ['.', ...SCROLLBARS] }),
    env,
    colorScheme: null, // Playwright forces light otherwise
  });
  const page = await app.firstWindow();
  return {
    app,
    page,
    userData,
    close: async () => {
      await app.close();
      if (!opts.keep) rmSync(userData, { recursive: true, force: true });
    },
  };
}

/** Close the window, as the red button does. The app stays, on a Mac. */
export async function closeWindow(app: ElectronApplication, page: Page): Promise<void> {
  await Promise.all([
    page.waitForEvent('close'),
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close()),
  ]);
}

/** Open the app again, as a click on its Dock icon does. */
export async function openAgain(app: ElectronApplication): Promise<Page> {
  const [next] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(({ app }) => void app.emit('activate')),
  ]);
  return next;
}

export interface DevCreds {
  server: string;
  kids: { name: string; password: string }[];
}

export async function devCreds(): Promise<DevCreds | null> {
  const file = resolve('.dev/jellyfin/credentials.json');
  if (!existsSync(file)) return null;
  const creds = JSON.parse(readFileSync(file, 'utf8')) as DevCreds;
  const up = await fetch(`${creds.server}/System/Info/Public`, {
    signal: AbortSignal.timeout(2000),
  }).then(
    (r) => r.ok,
    () => false,
  );
  return up ? creds : null;
}

/** Connect to the dev server and add kids "Ava" (kid-a) and "Ben" (kid-b). Ends on the insert-card screen. */
export async function setUpKids(page: Page, creds: DevCreds): Promise<void> {
  await page.getByRole('button', { name: /Jellyfin/ }).click();
  await page.getByLabel('Jellyfin address').fill(creds.server);
  await page.getByRole('button', { name: 'Connect' }).click();
  for (const [i, display] of ['Ava', 'Ben'].entries()) {
    if (i > 0) {
      await page.getByRole('button', { name: 'Grown-ups' }).click();
      await page.getByRole('button', { name: 'Add a kid' }).click();
    }
    await expect(page.getByRole('heading', { name: 'Add a kid' })).toBeVisible();
    await page.getByLabel("Kid's name").fill(display);
    await page.getByRole('button', { name: i ? 'owl' : 'fox' }).click();
    await page.getByLabel('Their Jellyfin username').fill(creds.kids[i]!.name);
    await page.getByLabel('Their Jellyfin password').fill(creds.kids[i]!.password);
    await page.getByRole('button', { name: 'Add kid' }).click();
    // The first kid leads on to the cards, a later one back to where they were added.
    if (i > 0) await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
  }
}

/**
 * A way to a server that can be cut: `down` drops every request. `revoke` turns every sign-in
 * made so far into an expired one.
 */
export async function proxy(target: string) {
  const to = new URL(target);
  const tokens = new Set<string>();
  const revoked = new Set<string>();
  const state = {
    url: '',
    down: false,
    /** Hold every request for this long first. */
    delayMs: 0,
    /** Every sign-in token that has come through. */
    tokens,
    revoke: () => tokens.forEach((t) => revoked.add(t)),
    close: () => {},
  };
  const server = createServer(async (req, res) => {
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
    if (state.down) return void req.socket.destroy();
    const token = /Token="([^"]+)"/.exec(req.headers.authorization ?? '')?.[1];
    if (token) {
      tokens.add(token);
      if (revoked.has(token)) return void res.writeHead(401).end();
    }
    const up = request(
      {
        host: to.hostname,
        port: to.port,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, host: to.host },
      },
      (answer) => {
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
      },
    );
    up.on('error', () => req.socket.destroy());
    req.pipe(up);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () => {
    server.closeAllConnections();
    server.close();
  };
  return state;
}
