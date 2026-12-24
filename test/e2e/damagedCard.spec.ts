import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

/** A folder source with kid "Ava", and a card with one loaded album. */
async function loadedCard() {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  const card = join(userData, 'fake-card');
  song(music, 'Band/Alb/01.mp3', { title: 'One', album: 'Alb', artist: 'Band', trackNumber: '1' });
  const launched = await launch({
    userData,
    fakeCards: [card],
    env: { OFFLINE_SYNCER_FAKE_VOLUMES: JSON.stringify({ [card]: { volumeUuid: 'CARD-1' } }) },
  });
  const { page } = launched;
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
  await page.getByRole('button', { name: /Load my card/ }).click();
  await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Pick more music' }).click();
  const list = join(card, '.offline-syncer/manifest.json');
  return { ...launched, card, list };
}

/** Both copies on the card, so neither can stand in for the other. */
const rewrite = (list: string, change: (text: string) => string) => {
  const text = change(readFileSync(list, 'utf8'));
  for (const file of [list, `${list}.bak`]) writeFileSync(file, text);
  return text;
};

const files = (card: string) =>
  readdirSync(card, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => [join(e.parentPath, e.name), readFileSync(join(e.parentPath, e.name), 'base64')])
    .sort();

const myCard = async (page: Page) => {
  await page.locator('.tab', { hasText: 'My card' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Alb' })).toBeVisible();
};

test('a list from a newer version is left alone', async () => {
  const { page, card, list, close } = await loadedCard();
  try {
    rewrite(list, (t) => t.replace('"schema": 2', '"schema": 3'));
    const before = files(card);
    await expect(page.getByRole('heading', { name: 'Tune Loader needs an update' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Whose card/ })).toHaveCount(0);
    expect(files(card)).toEqual(before);
  } finally {
    await close();
  }
});

test('a damaged list is brought back from this computer', async () => {
  const { page, card, list, close } = await loadedCard();
  try {
    const damaged = rewrite(list, (t) => t.slice(0, t.length / 2));
    await expect(page.getByRole('heading', { name: "Is this Ava's card?" })).toBeVisible();
    await expect(page.getByText('Tune Loader remembers 1 song on it.')).toBeVisible();
    await page.getByRole('button', { name: 'Yes, bring it back' }).click();
    await myCard(page);
    expect(readFileSync(join(card, '.offline-syncer/manifest.damaged.json'), 'utf8')).toBe(damaged);
  } finally {
    await close();
  }
});

test('a grown-up can bring back a damaged list too', async () => {
  const { page, card, list, close } = await loadedCard();
  try {
    const damaged = rewrite(list, (t) => t.slice(0, t.length / 2));
    await expect(page.getByRole('heading', { name: "Is this Ava's card?" })).toBeVisible();
    await page.getByRole('button', { name: 'Grown-ups' }).click();
    await expect(page.getByRole('button', { name: 'Set up as a new card' })).toBeVisible();
    await page.getByRole('button', { name: "Bring back Ava's list" }).click();
    await expect(page.getByRole('listitem').filter({ hasText: "Ava's card" })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Set up as a new card' })).toHaveCount(0);
    expect(readFileSync(join(card, '.offline-syncer/manifest.damaged.json'), 'utf8')).toBe(damaged);
  } finally {
    await close();
  }
});

test('a card whose list was wiped is offered back, or taken as new', async () => {
  const { page, card, close } = await loadedCard();
  try {
    // Pulled out, tidied up elsewhere, and put back.
    renameSync(card, `${card}-out`);
    await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
    rmSync(join(`${card}-out`, '.offline-syncer'), { recursive: true });
    renameSync(`${card}-out`, card);
    await expect(page.getByRole('heading', { name: "Is this Ava's card?" })).toBeVisible();
    await page.getByRole('button', { name: "No, it's a new card" }).click();
    await expect(page.getByRole('heading', { name: /Whose card/ })).toBeVisible();
  } finally {
    await close();
  }
});

test('a damaged list with no copy can be set up again by a grown-up', async () => {
  const { page, card, list, userData, close } = await loadedCard();
  try {
    // No copy on this computer, as if the card came from another one.
    rmSync(join(userData, 'cards'), { recursive: true });
    rewrite(list, () => '{ broken');
    const music = files(join(card, 'Music'));
    await expect(page.getByText('set this card up again')).toBeVisible();
    await page.getByRole('button', { name: 'Grown-ups' }).click();
    await page.getByRole('button', { name: 'Set up as a new card' }).click();
    await page.getByRole('button', { name: /Ava/ }).click();
    await expect(page.getByText('Set this up as a new card for Ava?')).toBeVisible();
    await page.getByRole('button', { name: 'Yes, set it up' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: "Ava's card" })).toBeVisible();
    expect(JSON.parse(readFileSync(list, 'utf8'))).toMatchObject({ owner: { name: 'Ava' } });
    expect(files(join(card, 'Music'))).toEqual(music);
  } finally {
    await close();
  }
});
