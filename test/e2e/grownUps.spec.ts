import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launch } from './helpers';

/** A kid on a folder of music: no server needed. */
async function folderKid(page: Page) {
  await page.getByRole('button', { name: /Folder/ }).click();
  await page.getByLabel('Folder', { exact: true }).fill(resolve('test/fixtures/music'));
  await page.getByRole('button', { name: 'Use this folder' }).click();
  await page.getByLabel("Kid's name").fill('Ava');
  await page.getByRole('button', { name: 'Add kid' }).click();
  await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
  await page.getByRole('button', { name: 'Grown-ups' }).click();
}

test('removing a kid, a music folder or the PIN asks first', async () => {
  const { page, close } = await launch();
  try {
    await folderKid(page);
    const ava = page.getByRole('listitem').filter({ hasText: 'Ava' });

    await ava.getByRole('button', { name: 'Remove' }).click();
    await expect(ava).toContainText("Remove Ava? The music on Ava's cards stays.");
    await expect(ava.getByRole('button', { name: 'No, keep' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(ava.getByRole('button', { name: 'Remove' })).toBeFocused();
    await ava.getByRole('button', { name: 'Remove' }).click();
    await ava.getByRole('button', { name: 'No, keep' }).click();
    await expect(ava).toContainText('all the music');

    // A folder a kid still uses stays, and says why.
    const source = page.getByRole('listitem').filter({ hasText: 'Folder' }).last();
    await source.getByRole('button', { name: 'Remove' }).click();
    await source.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(page.getByRole('alert')).toContainText('A kid still uses this music.');

    await page.getByRole('button', { name: '🔒 Set a PIN' }).click();
    for (let i = 0; i < 2; i++) {
      await page.keyboard.type('2468');
      await page.keyboard.press('Enter');
    }
    await page.getByRole('button', { name: 'Remove PIN' }).click();
    await expect(page.getByText('Then anyone can open this screen.')).toBeVisible();
    await page.getByRole('button', { name: 'No, keep' }).click();
    await expect(page.getByRole('button', { name: '🔒 Change PIN' })).toBeVisible();
    await page.getByRole('button', { name: 'Remove PIN' }).click();
    await page.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(page.getByRole('button', { name: '🔒 Set a PIN' })).toBeVisible();

    await ava.getByRole('button', { name: 'Remove' }).click();
    await ava.getByRole('button', { name: 'Yes, remove' }).click();
    // With no kid left, the next thing is to add one.
    await expect(page.getByRole('heading', { name: 'Add a kid' })).toBeVisible();
  } finally {
    await close();
  }
});
