import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

test('a load stopped half way, then a playlist that grows', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  const card = join(userData, 'fake-card');
  for (const n of [1, 2, 3, 4])
    song(music, `Band/Alb/0${n}.mp3`, {
      title: `Song ${n}`,
      album: 'Alb',
      artist: 'Band',
      trackNumber: String(n),
    });
  const { page, close } = await launch({
    userData,
    fakeCards: [card],
    env: { TUNE_LOADER_TEST_COPY_DELAY_MS: '1000' },
  });
  const load = page.getByRole('button', { name: /Load my card|Finish loading/ });
  const loadAll = async () => {
    await load.first().click();
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Pick more music' }).click();
  };
  const tab = (name: string) => page.locator('.tab', { hasText: name }).click();
  const row = (name: string) => page.getByRole('listitem').filter({ hasText: name });
  try {
    await page.getByRole('button', { name: /Folder/ }).click();
    await page.getByLabel('Folder', { exact: true }).fill(music);
    await page.getByRole('button', { name: 'Use this folder' }).click();
    await page.getByLabel("Kid's name").fill('Ava');
    await page.getByRole('button', { name: 'fox' }).click();
    await page.getByRole('button', { name: 'Add kid' }).click();
    await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();

    await page.locator('.tile', { hasText: 'Alb' }).click();
    await page.getByRole('button', { name: 'Put on my card' }).click();
    await load.click();
    // Any song of the first three will do: one exact count is on screen too briefly to count on.
    await expect(page.getByText(/^[123] of 4 songs$/)).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByRole('heading', { name: 'Stopped' })).toBeVisible();
    await page.getByRole('button', { name: 'OK' }).click();

    await tab('My card');
    await expect(row('Alb')).toContainText(/[123] of 4 songs · Not finished/);
    await expect(load.first()).toHaveText('🚀 Finish loading');
    await tab('Albums');
    const tile = page.locator('.tile', { hasText: 'Alb' });
    await expect(tile.getByLabel('Not finished yet')).toBeVisible();
    await tile.click();
    await expect(page.getByText("Some songs aren't on your card yet.")).toBeVisible();
    await loadAll();
    await tab('My card');
    await expect(row('Alb')).toContainText('4 songs');
    await expect(load).toHaveCount(0);

    // A playlist on the card gets another song.
    await tab('Playlists');
    await page.getByRole('button', { name: 'New playlist' }).click();
    await page.getByLabel('Playlist name').fill('Mix');
    await page.getByRole('button', { name: 'Make it!' }).click();
    // Making it ends on its page: leave before then and we get taken back there.
    await expect(page.getByRole('heading', { name: '📜 Mix' })).toBeVisible();
    const addSong = async (n: number) => {
      await tab('Albums');
      await page.locator('.tile', { hasText: 'Alb' }).click();
      await page.getByRole('button', { name: `Add Song ${n} to a playlist` }).click();
      await page.getByRole('dialog').getByRole('button', { name: '📜 Mix' }).click();
      await expect(page.getByText('Added a song to Mix')).toBeVisible();
    };
    await addSong(1);
    await tab('Playlists');
    await page.locator('.tile', { hasText: 'Mix' }).click();
    await page.getByRole('button', { name: 'Put on my card' }).click();
    await loadAll();
    await expect(load).toHaveCount(0);
    await addSong(2);
    await tab('My card');
    await expect(row('Mix')).toContainText('Changed · Load to update');
    await loadAll();
    await expect(load).toHaveCount(0);
    const m3u = join(card, 'Playlists/Mix.m3u');
    expect(existsSync(m3u)).toBe(true);
    expect(readFileSync(m3u, 'utf8').match(/^\.\.\/Music\/.*$/gm)).toHaveLength(2);
  } finally {
    await close();
  }
});
