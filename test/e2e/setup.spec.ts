import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { devCreds, launch, proxy, setUpKids } from './helpers';

const creds = await devCreds();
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

test('a slow sign-in never takes a kid out of their music', async () => {
  test.skip(!creds, 'needs `npm run dev:jellyfin`');
  const dir = mkdtempSync(join(tmpdir(), 'tune-loader-card-'));
  const card = join(dir, 'CARD');
  const server = await proxy(creds!.server);
  const { page, close } = await launch({ fakeCards: [card] });
  try {
    await setUpKids(page, { ...creds!, server: server.url });
    await press(page, 'Grown-ups');
    const ben = page.getByRole('listitem').filter({ hasText: 'Ben' });
    await ben.getByRole('button', { name: 'Sign in again' }).click();
    await page.getByLabel('Their Jellyfin password').fill(creds!.kids[1]!.password);
    server.delayMs = 1000;
    await press(page, 'Sign in');
    await press(page, 'Done');
    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();
    const out = page.getByRole('button', { name: 'Take my card out' });
    await expect(out).toBeVisible();
    // Two requests of a second each, and some to spare.
    await page.waitForTimeout(4000);
    await expect(out).toBeVisible();
  } finally {
    await close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
