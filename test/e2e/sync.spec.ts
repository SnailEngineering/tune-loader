import { existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { devCreds, launch, proxy, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds, 'needs `npm run dev:jellyfin`');

test('kid puts an album on the card, loads it, then takes it off again', async () => {
  test.setTimeout(120_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const { page, close } = await launch({ userData, fakeCards: [card] });
  try {
    await setUpKids(page, creds!);
    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();
    await expect(page.getByRole('button', { name: /Ava's card/ })).toBeVisible();

    await page.locator('.tile', { hasText: 'Happy Songs' }).click();
    await page.getByRole('button', { name: 'Put on my card' }).click();
    await expect(page.getByText('Press Load my card to copy it.')).toBeVisible();
    await page.getByRole('button', { name: '← Back' }).click();
    await expect(page.getByLabel('Going on my card', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: /Load my card \(1\)/ }).click();
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/new songs? on your card/)).toBeVisible();
    await page.getByRole('button', { name: 'Pick more music' }).click();

    const albumDir = join(card, 'Music', 'Sunny Band', 'Happy Songs (2019)');
    const songs = readdirSync(albumDir).filter((f) => f.endsWith('.mp3'));
    expect(songs.length).toBeGreaterThan(0);
    expect(songs[0]).toMatch(/^01 - /);
    await expect(page.getByLabel('On my card', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: /My card/ }).click();
    await expect(page.getByText(`· ${songs.length} songs`)).toBeVisible();
    await page.getByRole('button', { name: 'Take off' }).click();
    await expect(page.getByText('· Coming off')).toBeVisible();
    await page
      .getByRole('button', { name: /Load my card \(1\)/ })
      .first()
      .click();
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/taken off/)).toBeVisible();
    expect(existsSync(albumDir)).toBe(false);
  } finally {
    await close();
  }
});

test("a kid can't pick more than fits on the card", async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  // 65 MB card: the 64 MB safety margin leaves about 1 MB, less than any album.
  const { page, close } = await launch({
    userData,
    fakeCards: [card],
    env: { OFFLINE_SYNCER_FAKE_CAPACITY: String(65 * 1024 * 1024) },
  });
  try {
    await setUpKids(page, creds!);
    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();
    await page.locator('.tile', { hasText: 'Happy Songs' }).click();
    await page.getByRole('button', { name: 'Put on my card' }).click();
    await expect(page.getByRole('alert')).toHaveText(/won't fit on your card/);
    await expect(page.getByRole('button', { name: 'Put on my card' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Load my card/ })).toHaveCount(0);
  } finally {
    await close();
  }
});

test('songs come off while the music computer is away', async () => {
  test.setTimeout(120_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const server = await proxy(creds!.server);
  const { page, close } = await launch({ userData, fakeCards: [card] });
  try {
    await setUpKids(page, { ...creds!, server: server.url });
    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();
    await page.locator('.tile', { hasText: 'Happy Songs' }).click();
    await page.getByRole('button', { name: 'Put on my card' }).click();
    await page.getByRole('button', { name: '← Back' }).click();
    await page.getByRole('button', { name: /Load my card \(1\)/ }).click();
    await page.getByRole('button', { name: 'Pick more music' }).click();
    const albumDir = join(card, 'Music', 'Sunny Band', 'Happy Songs (2019)');
    expect(existsSync(albumDir)).toBe(true);

    server.down = true;
    await page.getByRole('button', { name: /My card/ }).click();
    await page.getByRole('button', { name: 'Take off' }).click();
    await page
      .getByRole('button', { name: /Load my card \(1\)/ })
      .first()
      .click();
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible();
    await expect(page.getByText(/taken off/)).toBeVisible();
    expect(existsSync(albumDir)).toBe(false);
  } finally {
    await close();
    server.close();
  }
});
