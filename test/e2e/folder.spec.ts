import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { COVER, song } from '../unit-helpers';
import { launch } from './helpers';

/** The whole journey from a plain folder of music: needs no server at all. */
test('a folder: set up, limit what a kid sees, load a card', async () => {
  test.setTimeout(90_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  const card = join(userData, 'fake-card');
  const sun = { album: 'Sunshine', artist: 'Band', performerInfo: 'Band', year: '2019' };
  song(music, 'Kids/Band/Sunshine/1.mp3', { ...sun, title: 'One', trackNumber: '1' });
  song(music, 'Kids/Band/Sunshine/2.mp3', { ...sun, title: 'Two', trackNumber: '2' });
  writeFileSync(join(music, 'Kids/Band/Sunshine/cover.jpg'), COVER);
  writeFileSync(join(music, 'Kids/Car.m3u'), 'Band/Sunshine/2.mp3\n');
  song(music, 'Grown/Night/Late/01 - Jazz.mp3');

  const { page, app, close } = await launch({ userData, fakeCards: [card] });
  try {
    await expect(page.getByRole('heading', { name: 'Set up Tune Loader' })).toBeVisible();
    await page.getByRole('button', { name: /Folder/ }).click();
    await page.getByLabel('Folder', { exact: true }).fill('smb://nas/music');
    await page.getByRole('button', { name: 'Use this folder' }).click();
    await expect(page.getByRole('alert')).toHaveText(/Connect to the network drive/);
    await page.getByLabel('Folder', { exact: true }).fill(music);
    await page.getByRole('button', { name: 'Use this folder' }).click();

    await page.getByLabel("Kid's name").fill('Ava');
    await page.getByRole('button', { name: 'fox' }).click();
    await page.getByLabel('Only some folders').check();
    await page.getByRole('button', { name: 'Add kid' }).click();
    await expect(page.getByRole('alert')).toHaveText('Pick who this kid is.');
    await page.getByLabel('Kids', { exact: true }).check();
    await page.getByRole('button', { name: 'Add kid' }).click();

    await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();
    const album = page.getByRole('button', { name: /Sunshine/ });
    await expect(album).toBeVisible();
    await expect(page.getByText('Late')).toHaveCount(0);
    await expect
      .poll(() =>
        album
          .locator('img')
          .evaluate((el) => (el as unknown as { naturalWidth: number }).naturalWidth),
      )
      .toBeGreaterThan(0);

    // Song buttons are big enough to hit, and leave room for the name on a small screen.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(800, 600),
    );
    await album.click();
    const buttons = page.locator('.track__tools button');
    await expect(buttons).toHaveCount(6); // two songs: play, put on the card, add
    for (const button of await buttons.all()) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(64);
    }
    expect((await page.locator('.track__title').first().boundingBox())!.width).toBeGreaterThan(200);
    // With the card's buttons and the tabs, the header is two lines.
    expect((await page.locator('header').boundingBox())!.height).toBeLessThan(170);
    await page.getByRole('button', { name: '← Back' }).click();

    // .m3u files are shown but can't be changed.
    await page.getByRole('button', { name: /Playlists/ }).click();
    await page.getByRole('button', { name: /Car/ }).click();
    await expect(page.getByText('Two')).toBeVisible();
    await expect(page.getByRole('button', { name: /Rename|Delete playlist/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Put on my card' }).click();
    await page.getByRole('button', { name: /Load my card \(1\)/ }).click();
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 30_000 });
    const dir = join(card, 'Music/Band/Sunshine (2019)');
    expect(readdirSync(dir).sort()).toEqual(['02 - Two.mp3', 'folder.jpg']);
    expect(readFileSync(join(card, 'Playlists/Car.m3u'), 'utf8')).toContain('02 - Two.mp3');
    expect(existsSync(join(music, 'Kids/Car.m3u'))).toBe(true);
    await page.getByRole('button', { name: 'Pick more music' }).click();
  } finally {
    await close();
  }
});
