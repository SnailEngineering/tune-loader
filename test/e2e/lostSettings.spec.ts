import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

const press = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name }).first().click();

async function addAva(page: Page, music: string) {
  await press(page, /Folder/);
  await page.getByLabel('Folder', { exact: true }).fill(music);
  await press(page, 'Use this folder');
  await page.getByLabel("Kid's name").fill('Ava');
  await press(page, 'Add kid');
  await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
}

test('unreadable settings are kept, and setting up again finds the card and playlists', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  const card = join(userData, 'card');
  song(music, 'Band/Sunshine/01 - One.mp3');
  const first = await launch({ userData, keep: true, fakeCards: [card] });
  const lost = first.page.getByText("Tune Loader couldn't read its old settings");
  try {
    await expect(first.page.getByRole('heading', { name: 'Set up Tune Loader' })).toBeVisible();
    await expect(lost).toHaveCount(0);
    await addAva(first.page, music);
    mkdirSync(card);
    await press(first.page, /Ava/);
    await first.page.locator('.tab', { hasText: 'Playlists' }).click();
    await press(first.page, 'New playlist');
    await press(first.page, /Bedtime/);
    await expect(first.page.getByRole('heading', { name: /Bedtime/ })).toBeVisible();
  } finally {
    await first.close();
  }

  for (const name of ['settings.json', 'settings.json.bak'])
    writeFileSync(join(userData, name), '{"schema": 2, "sources": [');
  const { page, close } = await launch({ userData, fakeCards: [card] });
  try {
    await expect(page.getByRole('alert')).toContainText("couldn't read its old settings");
    if (process.env['SHOT']) await page.screenshot({ path: process.env['SHOT'] });
    const kept = () => readdirSync(userData).filter((n) => n.startsWith('settings.unreadable-'));
    expect(kept()).toHaveLength(0);
    await press(page, /Folder/);
    await page.getByLabel('Folder', { exact: true }).fill(music);
    await press(page, 'Use this folder');
    await expect(page.getByLabel("Kid's name")).toBeVisible();
    expect(kept()).toHaveLength(2);
    expect(readFileSync(join(userData, kept()[0]!), 'utf8')).toContain('"sources": [');
    await page.getByLabel("Kid's name").fill('Ava');
    await press(page, 'Add kid');
    // Her card opens by itself, as before.
    await page.locator('.tab', { hasText: 'Playlists' }).click();
    await expect(page.locator('.tile', { hasText: 'Bedtime' })).toBeVisible();
  } finally {
    await close();
  }
});
