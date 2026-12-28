import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

const WIDTH = 800;
const LONG = 'The Extraordinarily Long Bedtime Adventures of a Very Small Dragon';

const press = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name }).first().click();

/** Ava's card is in, in the smallest window. "Long" is about 12 MB, "Rockets" 2 MB. */
async function setUp() {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  const card = join(userData, 'card');
  const add = (album: string, songs: number, bytes: number) => {
    for (let n = 1; n <= songs; n++) {
      const file = `Band/${album.slice(0, 7)}/${n}.mp3`;
      song(music, file, { title: `${album} ${n}`, album, artist: 'Band', trackNumber: `${n}` });
      appendFileSync(join(music, file), Buffer.alloc(bytes));
    }
  };
  add(LONG, 4, 3e6);
  add('Rockets', 1, 2e6);
  const launched = await launch({ userData, fakeCards: [card] });
  const { page, app } = launched;
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(800, 600),
  );
  await press(page, /Folder/);
  await page.getByLabel('Folder', { exact: true }).fill(music);
  await press(page, 'Use this folder');
  await page.getByLabel("Kid's name").fill('Ava');
  await press(page, 'Add kid');
  await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
  mkdirSync(join(card, 'Theirs'), { recursive: true });
  writeFileSync(join(card, 'Theirs', 'film.bin'), Buffer.alloc(5_000_000));
  writeFileSync(join(card, 'small.txt'), 'x');
  await press(page, /Ava/);
  return launched;
}

test('My card shows what is big, within a small window', async () => {
  const { page, close } = await setUp();
  const row = (name: string) => page.locator('.mycard__item').filter({ hasText: name });
  const names = () => page.locator('.mycard__name').allInnerTexts();
  try {
    await press(page, 'Put Rockets on my card');
    await press(page, `Put ${LONG} on my card`);
    // A playlist of nothing but songs from the long album, made after that was loaded.
    await press(page, /Load my card/);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible();
    await press(page, 'Pick more music');
    await page.locator('.tile', { hasText: LONG }).click();
    await press(page, 'Add to a playlist');
    await press(page, /New playlist/);
    await press(page, /Bedtime/);
    await expect(page.getByText(/^Made/)).toBeVisible();
    await press(page, /Playlists/);
    await page.locator('.tile', { hasText: '🌙 Bedtime' }).click();
    await press(page, 'Put on my card');

    await page.locator('.tab', { hasText: 'My card' }).click();
    await expect(row(LONG).locator('.mycard__size')).toHaveText(/^up to \d+ MB$/);
    await expect(row('🌙 Bedtime')).toContainText('Waiting to load · all in other picks too');
    await press(page, /Load my card/);
    await press(page, 'Pick more music');
    await page.locator('.tab', { hasText: 'My card' }).click();
    await expect(row(LONG)).toContainText('4 songs · all in other picks too');
    await expect(row('Theirs').locator('.mycard__size')).toHaveText('5 MB');
    if (process.env['SHOT']) await page.screenshot({ path: process.env['SHOT'] });

    // Off with the playlist, and the album's songs are its own again. Nothing changes places.
    await press(page, 'Biggest first');
    const before = await names();
    // The album and the playlist share it all, so neither frees anything by itself.
    expect(before.map((n) => n.split(/ ·|\n/)[0])).toEqual([
      'Rockets',
      LONG,
      '📜 🌙 Bedtime',
      'Theirs',
      'small.txt',
    ]);
    await row('🌙 Bedtime').getByRole('button', { name: 'Take off' }).click();
    await expect(row(LONG).locator('.mycard__size')).toHaveText(/^\d+ MB$/);
    expect((await names()).map((n) => n.split('·')[0])).toEqual(before.map((n) => n.split('·')[0]));
    for (const r of await page.locator('.mycard__item').all()) {
      const box = (await r.getByRole('button').boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(WIDTH);
    }
    if (process.env['SHOT']) await page.screenshot({ path: `${process.env['SHOT']}2.png` });
  } finally {
    await close();
  }
});
