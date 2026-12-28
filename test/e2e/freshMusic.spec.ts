import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

/** Music that changes while the app is open (a folder: no server needed). */
async function start(albums: number) {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  const add = (name: string, songs = 1) => {
    for (let n = 1; n <= songs; n++)
      song(music, `Band/${name}/${n}.mp3`, { title: `${name} ${n}`, album: name, artist: 'Band' });
  };
  for (let n = 1; n <= albums; n++) add(`Album ${String(n).padStart(2, '0')}`);
  const launched = await launch({ userData, fakeCards: [join(userData, 'card')] });
  const { app, page } = launched;
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(800, 600),
  );
  await page.getByRole('button', { name: /Folder/ }).click();
  await page.getByLabel('Folder', { exact: true }).fill(music);
  await page.getByRole('button', { name: 'Use this folder' }).click();
  await page.getByLabel("Kid's name").fill('Ava');
  await page.getByRole('button', { name: 'Add kid' }).click();
  await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
  mkdirSync(join(userData, 'card'));
  await page.getByRole('button', { name: /Ava/ }).click();
  await expect(page.locator('.tile')).toHaveCount(albums);
  /** Someone comes back to the window two minutes later. */
  const comeBack = async () => {
    const later = 'const now = Date.now.bind(Date); Date.now = () => now() + 120_000;';
    await app.evaluate((_, script) => void new Function(script)(), later);
    await page.evaluate(`${later} window.dispatchEvent(new Event('focus'));`);
  };
  return { ...launched, music, add, comeBack };
}

const tile = (page: Page, name: string) =>
  page.locator('.tile').filter({ has: page.locator(`.tile__title:text-is("${name}")`) });
const top = async (page: Page, name: string) => (await tile(page, name).boundingBox())!.y;
const away = (page: Page) => page.getByText("Can't reach the music computer.");

test('new music turns up without moving anything', async () => {
  const { page, close, add, comeBack } = await start(60);
  try {
    await page.getByRole('button', { name: 'Put Album 40 on my card' }).click();
    const picked = page.getByRole('button', { name: 'Take Album 40 off my card' });
    await expect(picked).toBeVisible();
    await tile(page, 'Album 40').focus();
    await page.waitForTimeout(300);
    const before = await top(page, 'Album 40');
    await page.evaluate(`document.activeElement.mark = 'same tile'`);
    // One row's worth, sorted before everything else.
    for (const n of [1, 2, 3, 4]) add(`Aardvark ${n}`);
    await comeBack();
    await expect(page.locator('.tile')).toHaveCount(64);
    await page.waitForTimeout(300);
    expect(Math.abs((await top(page, 'Album 40')) - before)).toBeLessThan(3);
    await expect(tile(page, 'Album 40')).toBeFocused();
    expect(await page.evaluate('document.activeElement.mark')).toBe('same tile');
    await expect(picked).toBeVisible();

    // An open page stays open.
    await tile(page, 'Album 40').click();
    const title = page.getByRole('heading', { name: 'Album 40' });
    await expect(title).toBeFocused();
    add('Another');
    await comeBack();
    await expect
      .poll(() => page.evaluate('window.api.library().then((r) => r.value.albums.length)'))
      .toBe(65);
    await expect(title).toBeFocused();
  } finally {
    await close();
  }
});

test('the music computer goes away and comes back', async () => {
  const { page, app, close, music, comeBack } = await start(2);
  const again = page.getByRole('button', { name: 'Try again' });
  try {
    renameSync(music, `${music}-away`);
    await comeBack();
    await expect(away(page)).toBeVisible();
    await expect(tile(page, 'Album 01')).toBeVisible();
    await again.click();
    await expect(page.getByRole('button', { name: 'Trying…' })).toBeVisible();
    await expect(again).toBeVisible();
    await expect(away(page)).toBeVisible();
    renameSync(`${music}-away`, music);
    await again.click();
    await expect(away(page)).toHaveCount(0);
    await expect(page.locator('.tab', { hasText: 'Albums' })).toBeFocused();

    // By itself too.
    renameSync(music, `${music}-away`);
    await comeBack();
    await expect(away(page)).toBeVisible();
    renameSync(`${music}-away`, music);
    await comeBack();
    await expect(away(page)).toHaveCount(0);

    // Nothing saved and no answer: the way out is there too.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('library:get');
      ipcMain.handle('library:get', () => ({
        ok: false,
        error: { code: 'unreachable', message: 'gone' },
      }));
    });
    await page.reload();
    await expect(page.getByText("Can't reach the music computer right now.")).toBeVisible();
    await again.click();
    await expect(tile(page, 'Album 01')).toBeVisible();
  } finally {
    await close();
    rmSync(music, { recursive: true, force: true });
  }
});
