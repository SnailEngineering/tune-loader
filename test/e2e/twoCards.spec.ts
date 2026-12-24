import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

/** A player with its own storage plus a card shows up as two cards at once. */
test('two new cards: picking one leads on to its owner, never back to the same question', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const cards = [join(userData, 'card-one'), join(userData, 'card-two')];
  for (const c of cards) mkdirSync(c);
  song(join(userData, 'music'), 'Band/Sunshine/01 - One.mp3');
  const { page, close } = await launch({ userData, fakeCards: cards });
  const manifest = (i: number) => existsSync(join(cards[i]!, '.offline-syncer/manifest.json'));
  try {
    await page.getByRole('button', { name: /Folder/ }).click();
    await page.getByLabel('Folder', { exact: true }).fill(join(userData, 'music'));
    await page.getByRole('button', { name: 'Use this folder' }).click();
    await page.getByLabel("Kid's name").fill('Ava');
    await page.getByRole('button', { name: 'Add kid' }).click();

    const which = page.getByRole('heading', { name: 'Which card?' });
    await expect(which).toBeVisible();
    await page.getByRole('button', { name: 'Grown-ups' }).click();
    await page.getByRole('button', { name: 'Done' }).click();

    await page
      .getByRole('button', { name: /New card/ })
      .nth(1)
      .click();
    await expect(page.getByRole('heading', { name: /Whose card is this/ })).toBeVisible();
    await page.getByRole('button', { name: 'Not now' }).click();
    await expect(which).toBeVisible();
    await page
      .getByRole('button', { name: /New card/ })
      .nth(1)
      .click();
    await page.getByRole('button', { name: /Ava/ }).click();
    await expect(page.getByRole('button', { name: /Sunshine/ })).toBeVisible();
    expect([manifest(0), manifest(1)].filter(Boolean)).toHaveLength(1);

    await page.getByRole('button', { name: /Ava's card/ }).click();
    await expect(which).toBeVisible();
    await page.getByRole('button', { name: /Ava's card/ }).click();
    await expect(page.getByRole('button', { name: /Sunshine/ })).toBeVisible();
  } finally {
    await close();
  }
});
