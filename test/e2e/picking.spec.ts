import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

/** Putting albums on a card, with folder music: no server needed. */
const numbered = (n: number) => `Album ${String(n).padStart(3, '0')}`;

/**
 * `look`: stop at "Just look around", with no card in yet.
 * `songs`: how many an album has, one unless named here.
 */
async function setUp(
  env: Record<string, string> = {},
  albums = 40,
  look = false,
  songs: Record<number, number> = {},
) {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  for (let n = 1; n <= albums; n++)
    for (let i = 1; i <= (songs[n] ?? 1); i++)
      song(music, `Band/${numbered(n)}/${i}.mp3`, {
        title: `${numbered(n)} song${i > 1 ? ` ${i}` : ''}`,
        album: numbered(n),
        artist: 'Band',
      });
  const card = join(userData, 'card');
  const launched = await launch({ userData, fakeCards: [card], env });
  const { page, app } = launched;
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(800, 600),
  );
  await page.getByRole('button', { name: /Folder/ }).click();
  await page.getByLabel('Folder', { exact: true }).fill(music);
  await page.getByRole('button', { name: 'Use this folder' }).click();
  await page.getByLabel("Kid's name").fill('Ava');
  await page.getByRole('button', { name: 'Add kid' }).click();
  await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
  if (look) await page.getByRole('button', { name: 'Just look around' }).click();
  else mkdirSync(card);
  await page.getByRole('button', { name: /Ava/ }).click();
  await expect(page.locator('.tile')).toHaveCount(albums);
  return { ...launched, userData, card };
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const put = (page: Page, n: number) => button(page, `Put ${numbered(n)} on my card`);
const off = (page: Page, n: number) => button(page, `Take ${numbered(n)} off my card`);
const tab = (page: Page, name: string) => page.locator('.tab', { hasText: name });

test("a pick that doesn't fit says so where the kid is", async () => {
  // Room for exactly one album beyond what is kept back.
  const { page, close } = await setUp({
    OFFLINE_SYNCER_FAKE_CAPACITY: String(64 * 1024 * 1024 + 250_000),
  });
  try {
    const search = page.getByLabel('Search', { exact: true });
    const alert = page.getByRole('alert');
    const refused = async () => {
      await put(page, 40).click();
      await expect(alert).toHaveText(/Album 040.*won't fit on your card/);
      await expect(alert).toBeInViewport({ ratio: 1 });
      await expect(put(page, 40)).toBeVisible();
    };
    await tab(page, 'Search').click();
    await search.fill('album');
    await put(page, 1).click();
    await expect(off(page, 1)).toBeVisible();
    await refused();
    expect(await page.evaluate<number>('window.scrollY')).toBeGreaterThan(500);

    await button(page, 'Close this message').click();
    await expect(alert).toHaveCount(0);
    await expect(tab(page, 'Search')).toBeFocused();

    // Another page, and taking something off, are the end of it.
    await refused();
    await tab(page, 'Albums').click();
    await expect(alert).toHaveCount(0);
    await tab(page, 'Search').click();
    await refused();
    await off(page, 1).click();
    await expect(alert).toHaveCount(0);
    await put(page, 1).click();
    await expect(off(page, 1)).toBeVisible();

    await tab(page, 'My card').click();
    await expect(page.locator('.meter')).toHaveAttribute('aria-valuetext', /Full/);
    await expect(page.getByText(/No room left/).first()).toBeVisible();
  } finally {
    await close();
  }
});

test('a refusal stays when the next pick goes on', async () => {
  // Room for a few one-song albums, but not for the eight songs of Album 002.
  const { page, close } = await setUp(
    { OFFLINE_SYNCER_FAKE_CAPACITY: String(64 * 1024 * 1024 + 500_000) },
    4,
    false,
    { 2: 8 },
  );
  try {
    const alert = page.getByRole('alert');
    await put(page, 2).click();
    await put(page, 1).click();
    await expect(off(page, 1)).toBeVisible();
    await expect(alert).toHaveText(/Album 002.*won't fit on your card/);
    await off(page, 1).click();
    await expect(alert).toHaveCount(0);
  } finally {
    await close();
  }
});

test('a slow check shows, and more presses change nothing', async () => {
  const { app, page, close } = await setUp();
  try {
    // Hold each pick until the test lets it go.
    await app.evaluate(({ ipcMain }) => {
      type Handler = (...args: unknown[]) => unknown;
      const real = (
        ipcMain as unknown as { _invokeHandlers: Map<string, Handler> }
      )._invokeHandlers.get('card:select-item')!;
      const g = globalThis as unknown as { calls: number; letGo: () => void };
      g.calls = 0;
      ipcMain.removeHandler('card:select-item');
      ipcMain.handle('card:select-item', async (...args) => {
        g.calls++;
        await new Promise<void>((r) => (g.letGo = r));
        return real(...args);
      });
    });
    const calls = () => app.evaluate(() => (globalThis as unknown as { calls: number }).calls);
    const letGo = () =>
      app.evaluate(() => (globalThis as unknown as { letGo: () => void }).letGo());

    await tab(page, 'Search').click();
    await page.getByLabel('Search', { exact: true }).fill('album');
    await put(page, 1).click();
    await expect(put(page, 1)).toHaveAttribute('aria-disabled', 'true');
    await expect(put(page, 1).locator('.spinner')).toBeVisible();
    await expect(put(page, 1)).toBeFocused();
    // Sent directly: a Playwright click would wait for the button to be ready.
    await put(page, 1).dispatchEvent('click');
    await put(page, 1).dispatchEvent('click');
    expect(await calls()).toBe(1);
    await letGo();
    await expect(off(page, 1)).toBeVisible();
    await expect(page.getByRole('button', { name: /Load my card \(1\)/ })).toBeVisible();

    await page.locator('.tile', { hasText: numbered(2) }).click();
    await page.getByRole('button', { name: 'Put on my card' }).click();
    await expect(page.getByText('Checking if it fits…')).toBeVisible();
    await letGo();
    await expect(page.getByText('Press Load my card to copy it.')).toBeVisible();
    await expect(page.getByText('Checking if it fits…')).toHaveCount(0);
  } finally {
    await close();
  }
});

test('albums go on the card from every list', async () => {
  // Few enough that all of them are on New! too.
  const { page, close } = await setUp({}, 4);
  try {
    const tile = (n: number) => page.locator('.tile', { hasText: numbered(n) });
    await put(page, 1).click();
    await expect(off(page, 1)).toHaveClass(/iconbutton--waiting/);
    await expect(tile(1).getByLabel('Going on my card', { exact: true })).toHaveCount(1);
    // Still on Albums.
    await expect(tab(page, 'Albums')).toHaveAttribute('aria-current', 'true');

    await tab(page, 'New!').click();
    await expect(off(page, 1)).toBeVisible();
    await tab(page, 'Artists').click();
    await page.locator('.tile', { hasText: 'Band' }).click();
    await expect(off(page, 1)).toBeVisible();
    await put(page, 2).click();
    await expect(off(page, 2)).toBeVisible();

    await page.getByRole('button', { name: /Load my card \(2\)/ }).click();
    await page.getByRole('button', { name: /^Pick more/ }).click();
    await tab(page, 'Albums').click();
    await expect(off(page, 1)).toHaveClass(/iconbutton--on/);

    // Its button is the next stop for Tab after a tile, and the arrows work from it.
    await tile(1).focus();
    await page.keyboard.press('Tab');
    await expect(off(page, 1)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(tile(2)).toBeFocused();
  } finally {
    await close();
  }
});

test('looking around says how to pick', async () => {
  const { page, card, close } = await setUp({}, 4, true);
  try {
    const hint = page.getByText('Put your card in to pick this.');
    const add = page.getByRole('button', { name: 'Put on my card' });
    const album = page.locator('.tile', { hasText: numbered(1) });
    await album.click();
    await expect(hint).toBeVisible();
    await expect(add).toHaveCount(0);
    await tab(page, 'Playlists').click();
    await page.getByRole('button', { name: 'New playlist' }).click();
    await page.getByRole('button', { name: /Bedtime/ }).click();
    await expect(page.getByRole('heading', { name: /Bedtime/ })).toBeVisible();
    await expect(hint).toBeVisible();
    await expect(add).toHaveCount(0);

    mkdirSync(card);
    await expect(page.getByRole('heading', { name: /Whose card/ })).toBeVisible();
    await page.getByRole('button', { name: /Ava/ }).click();
    await tab(page, 'Albums').click();
    await album.click();
    await expect(add).toBeVisible();
    await expect(hint).toHaveCount(0);
  } finally {
    await close();
  }
});
