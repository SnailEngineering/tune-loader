import { mkdirSync, mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

const press = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name }).first().click();
const insert = (page: Page) => page.getByRole('heading', { name: 'Put your music card in!' });

/** Ava's card is in, with Sunshine picked and not loaded. */
async function picked(storage?: string) {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  song(music, 'Band/Sunshine/1.mp3', { title: 'Morning', album: 'Sunshine', artist: 'Band' });
  const card = join(userData, 'card');
  const launched = await launch({
    userData,
    fakeCards: [card, ...(storage ? [join(userData, storage)] : [])],
  });
  const { page } = launched;
  await press(page, /Folder/);
  await page.getByLabel('Folder', { exact: true }).fill(music);
  await press(page, 'Use this folder');
  await page.getByLabel("Kid's name").fill('Ava');
  await press(page, 'Add kid');
  await expect(insert(page)).toBeVisible();
  mkdirSync(card);
  await press(page, /Ava/);
  await press(page, /Sunshine/);
  await press(page, /Put on my card/);
  await expect(page.getByRole('button', { name: /Load my card/ })).toBeVisible();
  return { ...launched, userData, card };
}

const question = (page: Page) => page.getByRole('dialog', { name: 'Load your card first?' });
const takeOut = (page: Page) => press(page, /Take my card out/);

test('taking out a card with changes waiting asks, and never holds on to it', async () => {
  const { page, close } = await picked();
  try {
    await takeOut(page);
    await expect(question(page)).toBeVisible();
    await press(page, 'Go back');
    await expect(question(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Load my card/ })).toBeVisible();

    await takeOut(page);
    await press(page, 'Take it out anyway');
    await expect(page.getByText('You can take the card out now!')).toBeVisible();
    await expect(insert(page)).toBeVisible();
  } finally {
    await close();
  }
});

test('"Load first" loads, and the Done screen takes the card out', async () => {
  const { page, app, close } = await picked();
  try {
    await takeOut(page);
    await press(page, /Load first/);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pick more music' })).toBeVisible();

    // A card that will not let go says so, and the screen stays.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('cards:eject');
      ipcMain.handle('cards:eject', () => ({
        ok: false,
        error: { code: 'card-busy', message: 'busy' },
      }));
    });
    await takeOut(page);
    await expect(page.getByText('Wait a sec… try again!')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible();

    await press(page, 'Pick more music');
    // Nothing is waiting now: no question.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('cards:eject');
      ipcMain.handle('cards:eject', (_e, ids: string[]) => ({
        ok: true,
        value: ids.map((volumeId) => ({ volumeId, error: null })),
      }));
    });
    await takeOut(page);
    await expect(page.getByText('You can take the card out now!')).toBeVisible();
    await expect(question(page)).toHaveCount(0);
  } finally {
    await close();
  }
});

test('the Done screen really ejects', async () => {
  const { page, close } = await picked();
  try {
    await press(page, /Load my card/);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible();
    await takeOut(page);
    await expect(page.getByText('You can take the card out now!')).toBeVisible();
    await expect(insert(page)).toBeVisible();
  } finally {
    await close();
  }
});

test('pulling the card closes the question', async () => {
  const { page, card, close } = await picked();
  try {
    await takeOut(page);
    await expect(question(page)).toBeVisible();
    renameSync(card, `${card}-out`);
    await expect(insert(page)).toBeVisible();
    await expect(page.locator('dialog')).toHaveCount(0);
    await press(page, 'Grown-ups');
    await expect(page.getByRole('heading', { name: 'Grown-ups', exact: true })).toBeVisible();
  } finally {
    await close();
  }
});

test('a player with its own storage and a card: both come out together', async () => {
  const { page, userData, close } = await picked('player');
  const box = page.getByRole('dialog', { name: 'What are you taking out?' });
  try {
    await press(page, /Load my card/);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible();
    mkdirSync(join(userData, 'player'));
    // The app sees the storage within a poll or two.
    await expect
      .poll(() => page.evaluate('window.api.cards().then((c) => c.length)'), { timeout: 10_000 })
      .toBe(2);

    await takeOut(page);
    await expect(box.getByRole('checkbox')).toHaveCount(2);
    for (const c of await box.getByRole('checkbox').all()) await expect(c).toBeChecked();
    await expect(box.getByText("Ava's card")).toBeVisible();
    await expect(box.getByText('PLAYER', { exact: true })).toBeVisible();

    // Leaving the card in keeps the kid where they were, and the box open for it.
    await box.getByRole('checkbox', { name: /Ava/ }).uncheck();
    await box.getByRole('button', { name: /Take out$/ }).click();
    await expect(page.getByText('You can take the card out now!')).toBeVisible();
    await expect(box).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible();

    // Put the storage back in: this time all of it goes.
    renameSync(join(userData, 'player'), join(userData, 'player-out'));
    await page.waitForTimeout(2500);
    mkdirSync(join(userData, 'player'));
    await expect
      .poll(() => page.evaluate('window.api.cards().then((c) => c.length)'), { timeout: 10_000 })
      .toBe(2);
    await takeOut(page);
    if (process.env['TUNE_LOADER_SHOT'])
      await page.screenshot({ path: process.env['TUNE_LOADER_SHOT'] });
    await box.getByRole('button', { name: /Take out 2/ }).click();
    await expect(page.getByText('All safe! You can take them out now!')).toBeVisible();
    await expect(insert(page)).toBeVisible();
    await expect(box).toHaveCount(0);
  } finally {
    await close();
  }
});
