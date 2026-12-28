import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launch } from './helpers';

const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

test('a wrong first music folder can be put right before there is a kid', async () => {
  const wrong = mkdtempSync(join(tmpdir(), 'tune-loader-wrong-'));
  const { page, close } = await launch();
  const useFolder = async (path: string) => {
    await page.getByRole('button', { name: /Folder/ }).click();
    await page.getByLabel('Folder', { exact: true }).fill(path);
    await press(page, 'Use this folder');
    await expect(page.getByRole('heading', { name: 'Add a kid' })).toBeVisible();
  };
  try {
    await useFolder(wrong);
    // Changing one's mind leads back here.
    await press(page, 'Use other music');
    await press(page, 'Cancel');
    await expect(page.getByRole('heading', { name: 'Add a kid' })).toBeVisible();
    await press(page, 'Use other music');
    await useFolder(resolve('test/fixtures/music'));
    await page.getByLabel('Music from').selectOption({ label: 'music (Folder)' });
    await page.getByLabel("Kid's name").fill('Ava');
    await press(page, 'Add kid');
    await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
  } finally {
    await close();
    rmSync(wrong, { recursive: true, force: true });
  }
});
