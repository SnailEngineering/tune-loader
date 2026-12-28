import { mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

/** Listening to folder music: no server needed. */
test('a song that would not play can be tried again', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  song(music, 'Band/Sunshine/01 - One.mp3');
  song(music, 'Band/Sunshine/02 - Two.mp3');
  const { page, close } = await launch({ userData });
  const press = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' }).click();
  try {
    await press(/Folder/);
    await page.getByLabel('Folder', { exact: true }).fill(music);
    await press('Use this folder');
    await page.getByLabel("Kid's name").fill('Ava');
    await press('Add kid');
    await press('Just look around');
    await press(/Ava/);
    await press(/Sunshine/);
    await expect(page.getByText('Two')).toBeVisible();

    const bar = page.getByRole('region', { name: 'Now playing' });
    const sorry = bar.getByText("Can't play this one here.");
    const playing = (name: string) => page.getByRole('button', { name: `Pause ${name}` });
    const [one, two] = ['01 - One.mp3', '02 - Two.mp3'].map((f) => join(music, 'Band/Sunshine', f));

    renameSync(one!, `${one}.away`);
    await press('Play One');
    await expect(sorry).toBeVisible();
    renameSync(`${one}.away`, one!);
    await press('Play One');
    await expect(playing('One')).toBeVisible();
    await expect(sorry).toHaveCount(0);

    // From the bar too, also after it was closed.
    renameSync(two!, `${two}.away`);
    await press('Play Two');
    await expect(sorry).toBeVisible();
    await bar.getByRole('button', { name: 'Stop' }).click();
    renameSync(`${two}.away`, two!);
    await press('Play Two');
    await expect(playing('Two')).toBeVisible();
    await bar.getByRole('button', { name: 'Pause' }).click();
    await bar.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(playing('Two')).toBeVisible();

    // Pressed twice before it could start: that is a pause, not a failure.
    await page.evaluate(`(async () => {
      const press = () => document.querySelector('[aria-label$=" One"][aria-pressed]').click();
      press();
      await Promise.resolve();
      press();
    })()`);
    await expect(bar).toContainText('One');
    await page.waitForTimeout(300);
    await expect(sorry).toHaveCount(0);
  } finally {
    await close();
  }
});
