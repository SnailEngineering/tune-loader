import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

async function setUp() {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  for (const [n, title] of ['Launch', 'Orbit', 'Landing'].entries())
    song(music, `Band/Rockets/${n + 1}.mp3`, {
      title,
      album: 'Rockets',
      artist: 'Band',
      trackNumber: String(n + 1),
    });
  const card = join(userData, 'card');
  const launched = await launch({ userData, fakeCards: [card] });
  const { page } = launched;
  const press = (name: string | RegExp) => page.getByRole('button', { name }).first().click();
  await press(/Folder/);
  await page.getByLabel('Folder', { exact: true }).fill(music);
  await press('Use this folder');
  await page.getByLabel("Kid's name").fill('Ava');
  await press('Add kid');
  await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
  return { ...launched, card, press };
}

test('a kid puts one song on the card, from its album or a search, and takes it off', async () => {
  const { page, card, press, close } = await setUp();
  const files = () =>
    (readdirSync(join(card, 'Music'), { recursive: true }) as string[]).filter((f) =>
      f.endsWith('.mp3'),
    );
  const load = async () => {
    await press(/Load my card/);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible();
    await press('Pick more music');
  };
  try {
    mkdirSync(card);
    await press(/Ava/);
    await press(/Rockets/);
    await press('Put Orbit on my card');
    await expect(page.getByRole('button', { name: 'Take Orbit off my card' })).toBeVisible();
    await load();
    expect(files()).toHaveLength(1);

    // From a search, and then the whole album: its songs go with it.
    await press(/Search/);
    await page.getByRole('searchbox').fill('landing');
    await press('Put Landing on my card');
    await press(/Albums/);
    await press(/Rockets/);
    await press('Put on my card');
    await expect(page.getByRole('button', { name: 'Launch goes with its album' })).toBeDisabled();
    await load();
    expect(files()).toHaveLength(3);

    // The album comes off, the songs picked by themselves stay.
    await press(/My card/);
    const row = (name: string) => page.locator('.mycard__item').filter({ hasText: name });
    await expect(row('Orbit')).toContainText('Song');
    await row('Rockets').getByRole('button', { name: 'Take off' }).click();
    await row('Orbit').getByRole('button', { name: 'Take off' }).click();
    await load();
    expect(files()).toHaveLength(1);
    expect(files()[0]).toContain('Landing');
  } finally {
    await close();
  }
});
