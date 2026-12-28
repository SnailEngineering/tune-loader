import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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

/** The same as ten minutes going by. */
const runOut = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as { api: TuneLoaderApi }).api.lockParent());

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

test('when the unlock runs out, the PIN is asked for and the form carries on', async () => {
  const { page, close } = await launch();
  try {
    await withPin(page);
    await press(page, 'Add a kid');
    const name = page.getByLabel("Kid's name");
    await name.fill('Ben');
    await press(page, 'frog');
    await runOut(page);
    await name.press('Enter');
    await expect(pad(page)).toBeVisible();
    await expect(page.getByText('It has been a while.')).toBeVisible();
    await type(page, '1111');
    await expect(page.getByText("That's not the PIN.")).toBeVisible();

    // Giving up leaves everything as it was typed.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alert')).toHaveText('Enter the grown-ups PIN first.');
    await expect(name).toHaveValue('Ben');
    await expect(page.getByRole('button', { name: 'frog' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await press(page, 'Add kid');
    await type(page, '2468');
    // It went through without pressing anything again.
    await expect(page.getByRole('listitem').filter({ hasText: 'Ben' })).toBeVisible();

    // A new PIN: what is typed for the old one must not reach the pad behind.
    await press(page, 'Settings');
    await press(page, '🔒 Change PIN');
    await type(page, '1357');
    await expect(page.getByRole('heading', { name: 'Type it again' })).toBeVisible();
    await runOut(page);
    await type(page, '1357');
    await expect(pad(page)).toBeVisible();
    await type(page, '2468');
    await expect(page.getByRole('button', { name: '🔒 Change PIN' })).toBeVisible();
    await press(page, '← Back');
    await press(page, 'Done');
    await press(page, 'Grown-ups');
    await type(page, '1357');
    await expect(page.getByRole('heading', { name: 'Kids' })).toBeVisible();
  } finally {
    await close();
  }
});

test('a forgotten PIN is taken out of the settings file, as docs/INSTALL.md says', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const first = await launch({ userData, keep: true });
  await withPin(first.page).finally(first.close);
  const file = join(userData, 'settings.json');
  const text = readFileSync(file, 'utf8');
  writeFileSync(file, text.replace(/"pin": \{[^}]*\}/, '"pin": null'));
  const { page, close } = await launch({ userData });
  try {
    await press(page, 'Grown-ups');
    await expect(page.getByText('No PIN yet')).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'Ava' })).toBeVisible();
  } finally {
    await close();
  }
});
