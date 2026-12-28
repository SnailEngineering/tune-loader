import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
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

test('an album goes on the card and off again right from the search results', async () => {
  const { page, card, press, close } = await setUp();
  try {
    await press('Just look around');
    await press(/Ava/);
    await press(/Search/);
    const box = page.getByRole('searchbox');
    const put = page.getByRole('button', { name: 'Put Rockets on my card' });
    const off = page.getByRole('button', { name: 'Take Rockets off my card' });
    const tile = page.locator('.tile', { hasText: 'Rockets' });
    await box.fill('rockets');
    await expect(tile).toBeVisible();
    // Only with a card to put it on.
    await expect(put).toHaveCount(0);

    mkdirSync(card);
    await expect(page.getByRole('heading', { name: /Whose card is this/ })).toBeVisible();
    await press(/Ava/);
    await press(/Search/);
    await box.fill('rockets');
    // From the tile, Tab goes to its button, and the arrows still know where they are.
    await tile.focus();
    await page.keyboard.press('Tab');
    await expect(put).toBeFocused();
    const size = (await put.boundingBox())!;
    expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(64);
    await page.keyboard.press('Home');
    await expect(tile).toBeFocused();

    await put.click();
    await expect(off).toBeVisible();
    // Still at the results, and ready to load.
    await expect(box).toHaveValue('rockets');
    await expect(page.getByRole('button', { name: /Load my card \(1\)/ })).toBeVisible();
    await off.click();
    await expect(put).toBeVisible();
    await expect(page.getByRole('button', { name: /Load my card/ })).toHaveCount(0);

    await put.click();
    if (process.env['SHOT']) await page.screenshot({ path: process.env['SHOT'] });
    await press(/Load my card/);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible();
    expect(readdirSync(join(card, 'Music'), { recursive: true }).join()).toContain('.mp3');
  } finally {
    await close();
  }
});

test('a grown-up changes the settings, and the app uses them', async () => {
  const { page, userData, press, close } = await setUp();
  const saved = () =>
    JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as Record<string, object>;
  try {
    await press('Grown-ups');
    await press('Settings');
    for (const name of ['Modern player', 'Good (192)', 'Quiet', '512 GB', '30 seconds']) {
      await press(name);
      await expect(page.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
    }
    expect(saved()).toMatchObject({
      player: { preset: 'modern', bitrate: 192_000 },
      preview: { volumeCap: 0.3, clipSeconds: 30 },
      drives: { maxEligibleBytes: 512 * 1024 ** 3 },
    });
    await press(/Back/);
    await press('Done');

    // Keep hold of the player to see what it was told.
    await page.evaluate(() => {
      const g = globalThis as unknown as { Audio: new () => { volume: number }; heard: unknown };
      const Real = g.Audio;
      g.Audio = class extends Real {
        constructor() {
          super();
          g.heard = this;
        }
      };
    });
    await press('Just look around');
    await press(/Ava/);
    await press(/Rockets/);
    await press('Play Launch');
    await expect
      .poll(() => page.evaluate('heard.volume'), { message: 'the volume chosen' })
      .toBeCloseTo(0.3);
    await expect(page.getByRole('button', { name: 'Pause Launch' })).toBeVisible();
    // The songs here are 3 seconds long: pretend this one has got to 30.
    await page.evaluate(
      "Object.defineProperty(heard, 'currentTime', { configurable: true, get: () => 30, set(v) { this.wentTo = v } }); heard.dispatchEvent(new Event('timeupdate'))",
    );
    await expect(page.getByRole('button', { name: 'Play Launch' })).toBeVisible();
    expect(await page.evaluate('[heard.paused, heard.wentTo]')).toEqual([true, 0]);
  } finally {
    await close();
  }
});
