import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

test('a name idea is offered once, and a kid who leaves the form stays where they went', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  song(join(userData, 'music'), 'Band/Sunshine/01 - One.mp3');
  const { app, page, close } = await launch({ userData });
  const press = (name: string | RegExp) => page.getByRole('button', { name }).click();
  const heading = (name: RegExp) => page.getByRole('heading', { name });
  try {
    await press(/Folder/);
    await page.getByLabel('Folder', { exact: true }).fill(join(userData, 'music'));
    await press('Use this folder');
    await page.getByLabel("Kid's name").fill('Ava');
    await press('Add kid');
    await press('Just look around');
    await press(/Ava/);
    await page.locator('.tab', { hasText: 'Playlists' }).click();
    const idea = (name: string) => page.locator('.chip', { hasText: name });
    await press('New playlist');
    await idea('Bedtime').click();
    await expect(heading(/Bedtime/)).toBeVisible();
    await page.locator('.tab', { hasText: 'Playlists' }).click();
    await expect(page.locator('.tile', { hasText: 'Bedtime' })).toBeVisible();
    await press('New playlist');
    await expect(idea('Road Trip')).toBeVisible();
    await expect(idea('Bedtime')).toHaveCount(0);
    await press('Cancel');

    // Hold the making of it until the kid has moved on.
    await app.evaluate(({ ipcMain }) => {
      type Handler = (...args: unknown[]) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const real = handlers.get('library:edit-playlist')!;
      ipcMain.removeHandler('library:edit-playlist');
      ipcMain.handle('library:edit-playlist', async (...args) => {
        await new Promise<void>((go) => Object.assign(globalThis, { letGo: go }));
        return real(...args);
      });
    });
    await press('New playlist');
    await page.getByLabel('Playlist name').fill('Mix');
    await press('Make it!');
    // Away and back: the form is gone, and the tile can only come from the playlist being made.
    await page.locator('.tab', { hasText: 'Albums' }).click();
    await page.locator('.tab', { hasText: 'Playlists' }).click();
    await app.evaluate(() => (globalThis as unknown as { letGo: () => void }).letGo());
    await expect(page.locator('.tile', { hasText: 'Mix' })).toBeVisible();
    await expect(heading(/Mix/)).toHaveCount(0);
  } finally {
    await close();
  }
});
