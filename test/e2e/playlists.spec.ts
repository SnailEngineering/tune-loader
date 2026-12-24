import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { devCreds, launch, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds, 'needs `npm run dev:jellyfin`');

test('a kid makes a playlist, reorders it, undoes a removal and loads it', async () => {
  test.setTimeout(120_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const { page, close } = await launch({ userData, fakeCards: [card] });
  try {
    await setUpKids(page, creds!);
    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();

    // Make "Road Trip" from a name idea.
    await page.getByRole('button', { name: /Playlists/ }).click();
    await page.getByRole('button', { name: 'New playlist' }).click();
    await page.getByRole('button', { name: '🚗 Road Trip' }).click();
    await expect(page.getByRole('heading', { name: '📜 🚗 Road Trip' })).toBeVisible();
    await expect(page.getByText(/No songs yet/)).toBeVisible();

    try {
      // Add a whole album, then one song again (skipped as a duplicate).
      await page.getByRole('button', { name: /Albums/ }).click();
      await page.getByRole('button', { name: /Happy Songs/ }).click();
      await page.getByRole('button', { name: 'Add to a playlist' }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /Road Trip/ })
        .click();
      await expect(page.getByText('Added 4 songs to 🚗 Road Trip 🎉')).toBeVisible();
      await page.getByRole('button', { name: 'Add Jump Around to a playlist' }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /Road Trip/ })
        .click();
      await expect(page.getByText('Already in 🚗 Road Trip!')).toBeVisible();

      // Reorder with the keyboard: Goodnight Moon (4th) up to 3rd.
      await page.getByRole('button', { name: /Playlists/ }).click();
      await page.getByRole('button', { name: /Road Trip/ }).click();
      const titles = page.locator('.track__title');
      await expect(titles).toHaveText([
        'Good Morning Sun',
        'Jump Around',
        'Rainy Day Dance',
        'Goodnight Moon',
      ]);
      await page.getByRole('button', { name: 'Move Goodnight Moon up' }).focus();
      await page.keyboard.press('Enter');
      await expect(titles).toHaveText([
        'Good Morning Sun',
        'Jump Around',
        'Goodnight Moon',
        'Rainy Day Dance',
      ]);

      // Take one out, then undo it.
      await page.getByRole('button', { name: 'Take Jump Around out' }).click();
      await expect(titles).toHaveCount(3);
      await page.getByRole('button', { name: /Undo taking out Jump Around/ }).click();
      await expect(titles).toHaveText([
        'Good Morning Sun',
        'Jump Around',
        'Goodnight Moon',
        'Rainy Day Dance',
      ]);

      // Put it on the card and load: the .m3u follows the playlist order.
      await page.getByRole('button', { name: 'Put on my card' }).click();
      await page.getByRole('button', { name: /Load my card \(1\)/ }).click();
      await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({
        timeout: 60_000,
      });
      await page.getByRole('button', { name: 'Pick more music' }).click();
      const m3uName = readdirSync(join(card, 'Playlists')).find((f) => f.endsWith('.m3u'))!;
      expect(m3uName).toMatch(/Road Trip/);
      const songs = readFileSync(join(card, 'Playlists', m3uName), 'utf8')
        .split('\r\n')
        .filter((l) => l.startsWith('../'))
        .map((l) => l.replace(/^.*\/\d+ - /, '').replace(/\.mp3$/, ''));
      expect(songs).toEqual([
        'Good Morning Sun',
        'Jump Around',
        'Goodnight Moon',
        'Rainy Day Dance',
      ]);
    } finally {
      // Leave the shared dev server as we found it.
      await page.getByRole('button', { name: /Playlists/ }).click();
      await page.getByRole('button', { name: /Road Trip/ }).click();
      await page.getByRole('button', { name: '🗑️ Delete playlist' }).click();
      await page.getByRole('button', { name: 'Yes, delete it' }).click();
      await expect(page.getByRole('button', { name: /Road Trip/ })).toHaveCount(0);
    }
  } finally {
    await close();
  }
});
