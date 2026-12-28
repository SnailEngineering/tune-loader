import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { TuneLoaderApi } from '../../src/shared/ipc';
import { closeWindow, launch, openAgain } from './helpers';

const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
/** Level 1: Settings has a "Grown-ups PIN" part too. */
const pad = (page: Page) => page.getByRole('heading', { name: 'Grown-ups PIN', level: 1 });
const kidsScreen = (page: Page) =>
  expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();

async function type(page: Page, pin: string) {
  await expect(page.locator('.pinpad').last()).toBeVisible();
  await page.keyboard.type(pin);
  await page.keyboard.press('Enter');
}

/** What main says, whatever is on the screen. */
const unlocked = (page: Page) =>
  page.evaluate(async () => {
    const { api } = globalThis as unknown as { api: TuneLoaderApi };
    return (await api.parentStatus()).unlocked;
  });

/** A kid on a folder, and a PIN set from the line on the Grown-ups page, which is where it ends. */
async function withPin(page: Page) {
  await page.getByRole('button', { name: /Folder/ }).click();
  await page.getByLabel('Folder', { exact: true }).fill(resolve('test/fixtures/music'));
  await press(page, 'Use this folder');
  await page.getByLabel("Kid's name").fill('Ava');
  await press(page, 'Add kid');
  await kidsScreen(page);
  await press(page, 'Grown-ups');
  const line = page.getByText('No PIN yet: anyone can open this screen.');
  await expect(line).toBeVisible();
  await press(page, 'Set a PIN');
  await type(page, '2468');
  await expect(page.getByRole('heading', { name: 'Type it again' })).toBeVisible();
  await type(page, '2468');
  await expect(line).toBeHidden();
}

test('every way out of the grown-ups screens locks them', async () => {
  const { app, page, close } = await launch();
  try {
    await withPin(page);
    // Adding a kid comes back here, still open, so more can be done.
    await press(page, 'Add a kid');
    await page.getByLabel("Kid's name").fill('Ben');
    await press(page, 'Add kid');
    await expect(page.getByRole('listitem').filter({ hasText: 'Ben' })).toBeVisible();
    expect(await unlocked(page)).toBe(true);
    await press(page, 'Done');
    await kidsScreen(page);
    await expect.poll(() => unlocked(page)).toBe(false);
    await press(page, 'Grown-ups');
    await expect(pad(page)).toBeVisible();
    await type(page, '2468');
    await expect(page.getByRole('heading', { name: 'Kids' })).toBeVisible();

    // With no kid left the next one is the first again, and leads on to the cards.
    for (const name of ['Ava', 'Ben']) {
      const kid = page.getByRole('listitem').filter({ hasText: name });
      await kid.getByRole('button', { name: 'Remove' }).click();
      await kid.getByRole('button', { name: 'Yes, remove' }).click();
    }
    await page.getByLabel("Kid's name").fill('Cleo');
    await press(page, 'Add kid');
    await kidsScreen(page);
    await expect.poll(() => unlocked(page)).toBe(false);

    // On a Mac the window can be closed on the spot, and opened again.
    if (process.platform !== 'darwin') return;
    await press(page, 'Grown-ups');
    await type(page, '2468');
    await expect(page.getByRole('heading', { name: 'Kids' })).toBeVisible();
    await closeWindow(app, page);
    const again = await openAgain(app);
    await kidsScreen(again);
    await expect.poll(() => unlocked(again)).toBe(false);
  } finally {
    await close();
  }
});
