import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

/** Ava's card is in. "Long" has four songs, "Short" one, and each takes a while to copy. */
async function setUp() {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  const card = join(userData, 'card');
  const add = (album: string, n: number) =>
    song(music, `Band/${album}/0${n}.mp3`, {
      title: `${album} ${n}`,
      album,
      artist: 'Band',
      trackNumber: String(n),
    });
  for (const n of [1, 2, 3, 4]) add('Long', n);
  add('Short', 1);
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
  mkdirSync(card);
  await press(page, /Ava/);
  return launched;
}

const press = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name }).first().click();
const heading = (page: Page, name: string) => page.getByRole('heading', { name });

test.describe('with the window closed', () => {
  test.skip(process.platform !== 'darwin', 'Mac only: elsewhere closing the window quits');

  for (const moment of ['asked to close', 'losing its page'] as const)
    test(`the app can be opened while the window is ${moment}`, async () => {
      const { app, page, close } = await setUp();
      try {
        const next = app.waitForEvent('window');
        await app.evaluate(({ app, BrowserWindow }, moment) => {
          const win = BrowserWindow.getAllWindows()[0]!;
          const activate = () => void app.emit('activate');
          if (moment === 'asked to close') win.once('close', () => setImmediate(activate));
          else win.webContents.once('destroyed', activate);
          win.close();
        }, moment);
        const again = await next;
        await expect(again.locator('.tile', { hasText: 'Short' })).toBeVisible();
        expect(page.isClosed()).toBe(true);
        expect(
          await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
        ).toBe(1);
      } finally {
        await close();
      }
    });
});
