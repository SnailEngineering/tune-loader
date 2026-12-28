import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

const press = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name }).first().click();
const heading = (page: Page, name: string) => page.getByRole('heading', { name });

/** Ava has an album of four songs that each take a while to copy, and her card is in. */
async function setUp() {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  const card = join(userData, 'card');
  for (const n of [1, 2, 3, 4])
    song(music, `Band/Long/0${n}.mp3`, { title: `Long ${n}`, album: 'Long', artist: 'Band' });
  const launched = await launch({
    userData,
    fakeCards: [card],
    env: { TUNE_LOADER_TEST_COPY_DELAY_MS: '700' },
  });
  const { page } = launched;
  await press(page, /Folder/);
  await page.getByLabel('Folder', { exact: true }).fill(music);
  await press(page, 'Use this folder');
  await page.getByLabel("Kid's name").fill('Ava');
  await press(page, 'Add kid');
  await expect(heading(page, 'Put your music card in!')).toBeVisible();
  const log = () => readFileSync(join(userData, 'logs', 'main.log'), 'utf8');
  return { ...launched, card, log };
}

/** Crash the page. Playwright's `page` is of no use from then on: `shown` and `click` go by main. */
const crash = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer(),
  );
const inPage = (app: ElectronApplication, script: string) =>
  app.evaluate(async ({ BrowserWindow }, script) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]!;
    if (webContents.isCrashed() || webContents.isLoadingMainFrame()) return null;
    try {
      return (await webContents.executeJavaScript(script)) as unknown;
    } catch (err) {
      // The page went while it was being asked: a crash takes a moment to show.
      if (/disposed|destroyed/.test(String(err))) return null;
      throw err;
    }
  }, script);
const shown = (app: ElectronApplication) => inPage(app, 'document.body.innerText');
const click = (app: ElectronApplication, name: string) =>
  inPage(
    app,
    `[...document.querySelectorAll('button')].find((b) => b.innerText.includes(${JSON.stringify(name)})).click()`,
  );

/** What the app asks when the window keeps crashing, and the button "pressed". */
const answer = (app: ElectronApplication, button: number) =>
  app.evaluate(({ dialog }, button) => {
    const asked: string[] = [];
    Object.assign(globalThis, { asked });
    dialog.showMessageBox = (async (opts: Electron.MessageBoxOptions) => {
      asked.push(opts.message);
      return { response: button, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, button);
const asked = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked);

test('a crashed window comes back, with the load still going', async () => {
  const { app, page, card, log, close } = await setUp();
  try {
    mkdirSync(card);
    await press(page, /Ava/);
    await press(page, 'Put Long on my card');
    await press(page, /Load my card/);
    await expect(page.getByText(/^1 of 4 songs$/)).toBeVisible();
    await crash(app);
    await expect.poll(() => shown(app)).toMatch(/[1-3] of 4 songs[^]*Don't take the card out yet!/);
    await expect
      .poll(() => shown(app), { timeout: 15_000 })
      .toMatch(/All done!\s+4 new songs on your card/);
    expect(log().match(/window crashed/g)).toHaveLength(1);
    // Told once.
    await click(app, 'Pick more music');
    await crash(app);
    await expect.poll(() => shown(app)).toContain('My card');
    expect(await shown(app)).not.toContain('All done!');
  } finally {
    await close();
  }
});

test('the grown-ups screens are locked after a crash', async () => {
  const { app, page, close } = await setUp();
  const unlocked = 'window.api.parentStatus().then((s) => s.unlocked)';
  try {
    await press(page, 'Grown-ups');
    await press(page, 'Set a PIN');
    for (let i = 0; i < 2; i++) {
      await expect(page.locator('.pinpad').last()).toBeVisible();
      await page.keyboard.type('2468');
      await page.keyboard.press('Enter');
    }
    await expect(page.getByText('No PIN yet')).toBeHidden();
    expect(await inPage(app, unlocked)).toBe(true);
    await crash(app);
    await expect.poll(() => shown(app)).toContain('Put your music card in!');
    expect(await inPage(app, unlocked)).toBe(false);
  } finally {
    await close();
  }
});

test('a window that keeps crashing is not loaded again for ever', async () => {
  const { app, close } = await setUp();
  try {
    await answer(app, 0);
    for (const n of [0, 0, 1]) {
      await crash(app);
      await expect.poll(() => shown(app)).toContain('Put your music card in!');
      expect(await asked(app)).toHaveLength(n);
    }
    await answer(app, 1);
    const gone = app.waitForEvent('close');
    for (let i = 0; i < 2; i++) {
      await crash(app);
      await expect.poll(() => shown(app)).toContain('Put your music card in!');
    }
    await crash(app);
    await gone;
  } finally {
    await close().catch(() => undefined);
  }
});

test('a screen that fails says so, and starting again shows how the load went', async () => {
  const { app, page, card, log, close } = await setUp();
  try {
    mkdirSync(card);
    await press(page, /Ava/);
    await press(page, 'Put Long on my card');
    await press(page, /Load my card/);
    await expect(page.getByText(/^1 of 4 songs$/)).toBeVisible();
    // Something no screen can draw.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.send('sync:event', {
        type: 'progress',
        progress: { phase: 'copying', filesDone: 1, filesTotal: 4, current: { title: {} } },
      }),
    );
    await expect(heading(page, 'Oops! Something got mixed up')).toBeVisible();
    await expect.poll(log).toMatch(/screen crashed: Error: .*[^]* at App /);
    // What `--smoke-test` counts: this must not pass for the app.
    expect(await page.locator('#root > :not([data-crashed])').count()).toBe(0);
    const again = page.getByRole('button', { name: 'Start again' });
    await expect(again).toBeFocused();
    if (process.env['SHOT']) await page.screenshot({ path: process.env['SHOT'] });
    await expect.poll(log, { timeout: 15_000 }).toContain('sync finished: done');
    await again.click();
    await expect(heading(page, 'All done!')).toBeVisible();
    await expect(page.getByText('4 new songs on your card')).toBeVisible();
  } finally {
    await close();
  }
});
