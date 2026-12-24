import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

const file = '.dev/audiobookshelf/credentials.json';
const creds = existsSync(file)
  ? (JSON.parse(readFileSync(file, 'utf8')) as {
      server: string;
      kid: { username: string; password: string };
    })
  : null;
const up =
  creds &&
  (await fetch(`${creds.server}/status`, { signal: AbortSignal.timeout(2000) }).then(
    (r) => r.ok,
    () => false,
  ));
test.skip(!up, 'needs `npm run dev:audiobookshelf`');

test('a kid with folder music gets audiobooks too, and loads both', async () => {
  test.setTimeout(90_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  song(join(userData, 'music'), 'Band/Sunshine/01 - One.mp3');
  const { page, close } = await launch({ userData, fakeCards: [card] });
  try {
    await page.getByRole('button', { name: /Folder/ }).click();
    await page.getByLabel('Folder', { exact: true }).fill(join(userData, 'music'));
    await page.getByRole('button', { name: 'Use this folder' }).click();
    await page.getByLabel("Kid's name").fill('Ava');
    await page.getByRole('button', { name: 'fox' }).click();
    await page.getByRole('button', { name: 'Add kid' }).click();

    await page.getByRole('button', { name: 'Grown-ups' }).click();
    await page.getByRole('button', { name: 'Add music or audiobooks' }).click();
    await page.getByRole('button', { name: /Audiobookshelf/ }).click();
    await page.getByLabel('Audiobookshelf address').fill(creds!.server);
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.getByRole('button', { name: /Add audiobooks/ }).click();
    await page.getByLabel('Their Audiobookshelf username').fill(creds!.kid.username);
    await page.getByLabel('Their Audiobookshelf password').fill('wrong');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByLabel('Their Audiobookshelf password').fill(creds!.kid.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText(`📚 ${creds!.kid.username}`)).toBeVisible();
    await page.getByRole('button', { name: 'Done' }).click();

    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();
    await page.getByRole('button', { name: /Sunshine/ }).click();
    await page.getByRole('button', { name: 'Put on my card' }).click();
    await page.getByRole('button', { name: /Audiobooks/ }).click();
    await expect(page.getByText('Midnight Case')).toHaveCount(0); // not this kid's library
    await page.getByRole('button', { name: /The Moon Garden/ }).click();
    await expect(page.getByText('Night Flowers')).toBeVisible();

    // The preview starts at the chapter, not at the start of the book.
    await page.getByRole('button', { name: 'Play Night Flowers' }).click();
    await expect(page.getByRole('button', { name: 'Pause Night Flowers' })).toBeVisible();
    await page.getByRole('button', { name: 'Stop' }).click();

    await page.getByRole('button', { name: 'Put on my card' }).click();
    await page.getByRole('button', { name: /Load my card \(2\)/ }).click();
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 40_000 });
    expect(readdirSync(join(card, 'Audiobooks/Ada Finch/The Moon Garden'))).toHaveLength(4);
    expect(readdirSync(join(card, 'Music/Band/Sunshine'))).toEqual(['01 - One.mp3']);
    await page.getByRole('button', { name: 'Pick more music' }).click();
    await page.getByRole('button', { name: /My card/ }).click();
    await expect(page.getByText('· 3 parts')).toBeVisible();
  } finally {
    await close();
  }
});
