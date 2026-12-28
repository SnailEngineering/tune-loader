import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch, type Launched } from './helpers';

/** The smallest window the app is used in. */
const WIDTH = 800;
const HEIGHT = 600;
/** As long as a name may be. */
const NAME = 'Maximiliana-Persephone Wigglesworth-Vane';
const LONG = 'The Extraordinarily Long Bedtime Adventures of a Very Small Dragon';

async function setUp(cards: string[] = [], env?: (userData: string) => Record<string, string>) {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  for (let n = 1; n <= 12; n++)
    song(music, `Band/Long/${n}.mp3`, {
      title: `Song number ${n} of a very long album indeed`,
      album: LONG,
      artist: 'Band',
      trackNumber: String(n),
    });
  song(music, 'Band/Rockets/1.mp3', { title: 'Launch', album: 'Rockets', artist: 'Band' });
  const fakeCards = cards.length ? cards.map((c) => join(userData, c)) : undefined;
  const launched = await launch({ userData, fakeCards, env: env?.(userData) });
  await launched.app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!),
    [WIDTH, HEIGHT],
  );
  const { page } = launched;
  await page.getByRole('button', { name: /Folder/ }).click();
  await page.getByLabel('Folder', { exact: true }).fill(music);
  await page.getByRole('button', { name: 'Use this folder' }).click();
  await page.getByLabel("Kid's name").fill(NAME);
  await page.getByRole('button', { name: 'color #7B3FE4' }).click();
  await page.getByRole('button', { name: 'Add kid' }).click();
  await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
  return { ...launched, userData };
}

const press = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name }).first().click();

/** All of it is in the window, without scrolling there. */
async function inWindow(what: Locator) {
  const box = (await what.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(WIDTH);
  expect(box.y + box.height).toBeLessThanOrEqual(HEIGHT);
}

const sideways = (page: Page) =>
  page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');

async function browsing(launched: Launched & { userData: string }) {
  const { page, userData } = launched;
  mkdirSync(join(userData, 'card'));
  await press(page, new RegExp(NAME));
  await expect(page.getByTestId('card-info')).toBeVisible();
}

test('the header, the menus and the last rows stay on a small screen', async () => {
  const launched = await setUp(['card']);
  const { page, close } = launched;
  try {
    await browsing(launched);
    await press(page, /Extraordinarily/);
    await inWindow(page.getByRole('heading', { name: LONG }));
    await press(page, /Put on my card/);

    // The worst the header gets: the longest name, a load waiting and every button.
    const header = page.locator('header');
    const load = page.getByRole('button', { name: /Load my card/ });
    await expect(load).toBeVisible();
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(170);
    for (const control of [
      header.getByTitle(new RegExp(NAME)),
      load,
      page.locator('.cardinfo__free'),
      page.getByRole('button', { name: 'Take my card out' }),
      ...(await page.locator('.tab').all()),
    ])
      await inWindow(control);
    await expect(page.locator('.cardinfo__free')).toHaveText(/left$/);
    expect(await sideways(page)).toBe(0);
    // Room to spare beside the tabs: a scrollbar takes 15 to 17 pixels, and other fonts are wider.
    const tabsEnd = async () => {
      const box = (await page.locator('.tabs .tab').last().boundingBox())!;
      return box.x + box.width;
    };
    expect(await tabsEnd()).toBeLessThan(WIDTH - 50);
    // One more, for audiobooks, next to Back.
    await page.evaluate(`{
      const more = document.querySelector('.tabs .tab').cloneNode();
      more.id = 'more';
      more.textContent = '📚 Audiobooks';
      document.querySelector('.tabs').append(more);
    }`);
    expect(await tabsEnd()).toBeLessThan(WIDTH - 25);
    await page.evaluate(`document.querySelector('#more').remove()`);

    // The menu for the last song of a long album.
    const last = page.getByRole('button', { name: /^Add Song number 12 .* to a playlist$/ });
    await last.click();
    const dialog = page.getByRole('dialog', { name: 'Add to a playlist' });
    await inWindow(dialog);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(last).toBeFocused();

    // Nothing hides behind the player.
    await press(page, /^Play Song number 1 /);
    const player = page.getByRole('region', { name: 'Now playing' });
    await expect(player).toBeVisible();
    await page.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)');
    const row = (await last.boundingBox())!;
    // However far down, the way back is in sight.
    await inWindow(page.getByRole('button', { name: '← Back' }));
    expect(row.y + row.height).toBeLessThanOrEqual((await player.boundingBox())!.y);
    await expect(player).toHaveCSS('border-top-color', 'rgb(123, 63, 228)');

    // A click outside closes it too.
    await last.click();
    await page.mouse.click(5, 5);
    await expect(dialog).toHaveCount(0);

    // Pulling the card takes an open menu with it, and leaves nothing in the way.
    await last.click();
    await expect(dialog).toBeVisible();
    renameSync(join(launched.userData, 'card'), join(launched.userData, 'pulled'));
    await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
    await expect(page.locator('dialog')).toHaveCount(0);
    await press(page, 'Grown-ups');
    await expect(page.getByRole('heading', { name: 'Grown-ups', exact: true })).toBeVisible();
  } finally {
    await close();
  }
});

test('tiles in a row look alike, and a new playlist has room around it', async () => {
  const launched = await setUp(['card']);
  const { page, close } = launched;
  try {
    await browsing(launched);
    const tiles = page.locator('.tile');
    await expect(tiles).toHaveCount(2);
    for (const tile of await tiles.all()) {
      const box = (await tile.boundingBox())!;
      const cover = (await tile.locator('.cover').boundingBox())!;
      const title = (await tile.locator('.tile__title').boundingBox())!;
      expect(cover.x + cover.width).toBeCloseTo(box.x + box.width - (cover.x - box.x), 0);
      expect(cover.height).toBeCloseTo(cover.width, 0);
      expect(title.y - (cover.y + cover.height)).toBeLessThan(10);
    }

    await press(page, /Playlists/);
    await press(page, 'New playlist');
    await press(page, /Bedtime/);
    await expect(page.getByRole('heading', { name: /Bedtime/ })).toBeVisible();
    await press(page, /Playlists/);
    const button = (await page.getByRole('button', { name: 'New playlist' }).boundingBox())!;
    const tile = (await page.locator('.tile').boundingBox())!;
    expect(tile.y - (button.y + button.height)).toBeGreaterThanOrEqual(12);
  } finally {
    await close();
  }
});

test('the screens about cards and the PIN fit a small screen', async () => {
  const launched = await setUp(['card']);
  const { page, userData, close } = launched;
  try {
    mkdirSync(join(userData, 'card'));
    await expect(page.getByRole('heading', { name: /Whose card/ })).toBeVisible();
    for (const name of [new RegExp(NAME), 'Not now', 'Just look around', 'Grown-ups'])
      await inWindow(page.getByRole('button', { name }));

    await press(page, 'Grown-ups');
    await press(page, 'Settings');
    await press(page, /Set a PIN/);
    const whole = async () => {
      for (const key of ['1', 'OK', 'Delete', 'Cancel'])
        await inWindow(page.getByRole('button', { name: key, exact: true }));
    };
    await whole();
    // Tab stays on the pad: the screen behind it is out of reach.
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press('Tab');
      expect(
        await page.evaluate("!document.activeElement.closest('#root')"),
        'focus behind the pad',
      ).toBe(true);
    }
    await page.evaluate('document.activeElement.blur()');
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Type it again' })).toBeVisible();
    await page.keyboard.type('1234');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /Change PIN/ })).toBeVisible();
    await press(page, /Back/);
    await press(page, 'Done');
    await press(page, 'Grown-ups');
    await expect(page.getByRole('heading', { name: 'Grown-ups PIN' })).toBeVisible();
    for (let i = 0; i < 5; i++) {
      for (const key of ['9', '9', '9', '9', 'OK'])
        await page.getByRole('button', { name: key, exact: true }).click();
    }
    await expect(page.getByText('Too many tries.')).toBeVisible();
    await whole();
  } finally {
    await close();
  }
});

test('the exits stay on screen with three kids, and when a card may be a known one', async () => {
  const launched = await setUp(['card'], (userData) => ({
    OFFLINE_SYNCER_FAKE_VOLUMES: JSON.stringify({
      [join(userData, 'card')]: { volumeUuid: 'CARD-1' },
    }),
  }));
  const { page, userData, close } = launched;
  const card = join(userData, 'card');
  try {
    for (const name of ['Ben', 'Cleo']) {
      await press(page, 'Grown-ups');
      await press(page, 'Add a kid');
      await page.getByLabel("Kid's name").fill(name);
      await press(page, 'Add kid');
      await press(page, 'Done');
      await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
    }
    mkdirSync(card);
    await expect(page.getByRole('heading', { name: /Whose card/ })).toBeVisible();
    for (const name of [/Cleo/, 'Just look around', 'Grown-ups'])
      await inWindow(page.getByRole('button', { name }));

    await press(page, /Ben/);
    await press(page, /Rockets/);
    await press(page, /Put on my card/);
    await press(page, /Load my card/);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible();
    // Pulled out, tidied up elsewhere, and put back.
    renameSync(card, `${card}-out`);
    await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
    rmSync(join(`${card}-out`, '.offline-syncer'), { recursive: true });
    renameSync(`${card}-out`, card);
    await expect(page.getByRole('heading', { name: "Is this Ben's card?" })).toBeVisible();
    for (const name of [
      'Yes, bring it back',
      "No, it's a new card",
      'Not now',
      'Just look around',
      'Grown-ups',
    ])
      await inWindow(page.getByRole('button', { name }));
  } finally {
    await close();
  }
});
