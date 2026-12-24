import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { TuneLoaderApi } from '../../src/shared/ipc';
import { song } from '../unit-helpers';
import { launch } from './helpers';

async function addFolder(page: Page, path: string) {
  await page.getByLabel('Folder', { exact: true }).fill(path);
  await page.getByRole('button', { name: 'Use this folder' }).click();
}

async function addKid(page: Page) {
  await page.getByLabel("Kid's name").fill('Ava');
  await page.getByRole('button', { name: 'fox' }).click();
  await page.getByRole('button', { name: 'Add kid' }).click();
}

/** Ask main directly, past the screens. */
const claim = (page: Page) =>
  page.evaluate(async () => {
    const api = (globalThis as unknown as { api: TuneLoaderApi }).api;
    const [card] = await api.cards();
    const { profiles } = await api.getState();
    const r = await api.claimCard(card!.volumeId, profiles[0]!.id);
    return r.ok ? 'claimed' : r.error.code;
  });

test('the drive the music is on is never used as a card', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const drive = join(userData, 'usbdrive');
  const original = join(drive, 'Family/Band/Alb/01.mp3');
  song(drive, 'Family/Band/Alb/01.mp3', { title: 'Only copy', album: 'Alb', artist: 'Band' });

  const { page, close } = await launch({ userData, fakeCards: [drive] });
  try {
    await page.getByRole('button', { name: /Folder/ }).click();
    await addFolder(page, join(drive, 'Family'));
    await addKid(page);
    await expect(page.getByText('Your music library is on this drive')).toBeVisible();
    await expect(page.getByRole('heading', { name: /Whose card/ })).toHaveCount(0);
    expect(await claim(page)).toBe('card-protected');
    expect(existsSync(join(drive, '.offline-syncer'))).toBe(false);
    expect(existsSync(original)).toBe(true);

    // With only that drive in, the family is not stuck.
    await page.getByRole('button', { name: 'Just look around' }).click();
    await page.getByRole('button', { name: /Ava/ }).click();
    await expect(page.locator('.tile', { hasText: 'Alb' })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Grown-ups' }).click();
    await expect(page.getByRole('button', { name: 'Add a kid' })).toBeVisible();
  } finally {
    await close();
  }
});

test('a drive claimed before its music folder was added stops being a card', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const drive = join(userData, 'usbdrive');
  const music = join(userData, 'music');
  song(music, 'Band/Alb/01.mp3', { title: 'One', album: 'Alb', artist: 'Band' });
  song(drive, 'Family/Band/Alb/01.mp3', { title: 'Only copy', album: 'Alb', artist: 'Band' });

  const { page, close } = await launch({ userData, fakeCards: [drive] });
  try {
    await page.getByRole('button', { name: /Folder/ }).click();
    await addFolder(page, music);
    await addKid(page);
    await page.getByRole('button', { name: /Ava/ }).click();
    await expect(page.getByTestId('card-info')).toBeVisible();

    const added = await page.evaluate(
      async (path) => {
        const api = (globalThis as unknown as { api: TuneLoaderApi }).api;
        return (await api.connectSource({ kind: 'folder', path })).ok;
      },
      join(drive, 'Family'),
    );
    expect(added).toBe(true);
    await expect(page.getByText('Your music library is on this drive')).toBeVisible();
    await expect(page.getByTestId('card-info')).toHaveCount(0);
    expect(existsSync(join(drive, 'Family/Band/Alb/01.mp3'))).toBe(true);
  } finally {
    await close();
  }
});
