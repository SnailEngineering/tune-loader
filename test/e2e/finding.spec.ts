import { mkdirSync, mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

/** 120 albums of one song, a few with names that matter. */
const SPECIAL = ['Éclair', 'The Tractor Song', 'Dinosaur Stomp', '2 Little Ducks'];
const numbered = (n: number) => `Album ${String(n).padStart(3, '0')}`;

function addAlbum(music: string, name: string, artist = 'Band') {
  song(music, `${artist}/${name}/1.mp3`, { title: `${name} song`, album: name, artist });
}

async function setUp() {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const music = join(userData, 'music');
  for (let n = 1; n <= 116; n++) addAlbum(music, numbered(n));
  for (const name of SPECIAL) addAlbum(music, name, 'Friends');
  const launched = await launch({ userData, fakeCards: [join(userData, 'card')] });
  const { page, app } = launched;
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(800, 600),
  );
  await page.getByRole('button', { name: /Folder/ }).click();
  await page.getByLabel('Folder', { exact: true }).fill(music);
  await page.getByRole('button', { name: 'Use this folder' }).click();
  await page.getByLabel("Kid's name").fill('Ava');
  await page.getByRole('button', { name: 'Add kid' }).click();
  await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
  mkdirSync(join(userData, 'card'));
  await page.getByRole('button', { name: /Ava/ }).click();
  await expect(page.locator('.tile')).toHaveCount(120);
  return { ...launched, userData, music };
}

const press = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name }).first().click();
const tab = (page: Page, name: string) => page.locator('.tab', { hasText: name }).click();
const tile = (page: Page, name: string) =>
  page.locator('.tile').filter({ has: page.locator(`.tile__title:text-is("${name}")`) });
const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });
const top = async (what: Locator) => (await what.boundingBox())!.y;
/** Tiles take their real height a frame after they show: let that pass before measuring. */
const settled = (page: Page) =>
  page.evaluate(`new Promise((done) => {
    let frames = 12;
    const next = () => (frames-- ? requestAnimationFrame(next) : done());
    next();
  })`);
const scrolled = (page: Page) => page.evaluate('window.scrollY');

/** Below the header and above the window's end. */
async function inSight(page: Page, what: Locator) {
  const header = (await page.locator('header').boundingBox())!;
  const box = (await what.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
  expect(box.y).toBeLessThan(600);
}

/** Open the tile, look, go back: the same tile is where it was, with the focus. */
async function thereAndBack(
  page: Page,
  what: Locator,
  title: string,
  between?: () => Promise<void>,
) {
  await what.scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, -60);
  await page.waitForTimeout(300);
  // Where it is at the press itself: clicking may scroll a little first.
  await page.evaluate(`addEventListener('click',
    (e) => (window.pressedAt = e.target.closest('.tile').getBoundingClientRect().top),
    { capture: true, once: true })`);
  await what.click();
  const before = (await page.evaluate('window.pressedAt')) as number;
  await expect(heading(page, title)).toBeFocused();
  expect(await scrolled(page)).toBe(0);
  await between?.();
  await page.getByRole('button', { name: '← Back' }).click();
  await expect(what).toBeFocused();
  await expect.poll(async () => Math.abs((await top(what)) - before)).toBeLessThan(3);
}

test('Back returns to the same tile, also after the library has changed', async () => {
  test.setTimeout(60_000);
  const { page, app, close } = await setUp();
  try {
    await tab(page, 'Playlists');
    await press(page, 'New playlist');
    await press(page, /Bedtime/);
    await expect(heading(page, '📜 🌙 Bedtime')).toBeVisible();

    await tab(page, 'Artists');
    await thereAndBack(page, tile(page, 'Friends'), 'Friends', async () => {
      // And from an artist's page to one of their albums and back.
      await thereAndBack(page, tile(page, 'Dinosaur Stomp'), 'Dinosaur Stomp');
    });

    await tab(page, 'Playlists');
    await thereAndBack(page, tile(page, '🌙 Bedtime'), '📜 🌙 Bedtime');

    await tab(page, 'Search');
    await page.getByLabel('Search', { exact: true }).fill('album 1');
    await thereAndBack(page, tile(page, numbered(115)), numbered(115));
    await expect(page.getByLabel('Search', { exact: true })).toHaveValue('album 1');

    await tab(page, 'Albums');
    const album = tile(page, numbered(80));
    await thereAndBack(page, album, numbered(80), async () => {
      // Making a playlist reads the library again, and a new album has turned up before it.
      const now = (await page.evaluate('window.api.library()')) as { value: { albums: object[] } };
      const added = { ...now.value.albums[0], id: 'new-one', name: 'Aardvark' };
      now.value.albums.unshift(added);
      await answer(app, 'library:refresh', `return ${JSON.stringify(now)};`);
      await press(page, 'Add to a playlist');
      await press(page, /Bedtime/);
      await expect(page.getByText(/to 🌙 Bedtime/)).toBeVisible();
    });
    await expect(page.locator('.tile')).toHaveCount(121);

    // A tile that is gone by the time of coming back: the tab has the focus, at the top.
    await tab(page, 'Playlists');
    await tile(page, '🌙 Bedtime').click();
    await press(page, /Delete playlist/);
    await press(page, 'Yes, delete it');
    await expect(page.locator('.tab', { hasText: 'Playlists' })).toBeFocused();
  } finally {
    await close();
  }
});

test('the keyboard walks the tiles, and Escape does one thing at a time', async () => {
  const { page, close } = await setUp();
  try {
    const tiles = page.locator('.tile');
    const focused = () =>
      page.evaluate('[...document.querySelectorAll(".tile")].indexOf(document.activeElement)');
    const columns = (await page.evaluate(
      '[...document.querySelectorAll(".tile")].filter((t, _, a) => t.getBoundingClientRect().top === a[0].getBoundingClientRect().top).length',
    )) as number;
    expect(columns).toBeGreaterThan(1);
    // One stop for the whole grid.
    await expect(page.locator('.tile[tabindex="0"]')).toHaveCount(1);
    await tiles.first().focus();
    await page.keyboard.press('ArrowRight');
    expect(await focused()).toBe(1);
    await page.keyboard.press('ArrowDown');
    expect(await focused()).toBe(1 + columns);
    await page.keyboard.press('End');
    expect(await focused()).toBe(119);
    await inSight(page, tiles.nth(119));
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
    await inSight(page, tiles.nth(119 - 6 * columns));
    await page.keyboard.press('Home');
    expect(await focused()).toBe(0);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Tab');
    expect(await focused()).toBe(-1);
    await page.keyboard.press('Shift+Tab');
    expect(await focused()).toBe(1);

    await page.keyboard.press('Enter');
    const back = page.getByRole('button', { name: '← Back' });
    await expect(back).toBeVisible();
    await press(page, 'Add to a playlist');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(back).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(back).toHaveCount(0);
    expect(await focused()).toBe(1);
  } finally {
    await close();
  }
});

test('a long list can be jumped through by letter', async () => {
  const { page, close } = await setUp();
  try {
    await press(page, 'A–Z');
    const dialog = page.getByRole('dialog', { name: 'Jump to a letter' });
    await expect(dialog.getByRole('button', { name: 'Q', exact: true })).toBeDisabled();
    for (const button of await dialog.locator('.letter').all()) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(64);
      expect(box.y + box.height).toBeLessThanOrEqual(600);
    }
    await dialog.getByRole('button', { name: 'T', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const tractor = tile(page, 'The Tractor Song');
    await expect(tractor).toBeFocused();
    // Seen as well as focused, although a mouse did the pressing.
    await expect(tractor).toHaveCSS('outline-style', 'solid');
    await inSight(page, tractor);

    await press(page, 'A–Z');
    await dialog.getByRole('button', { name: '#', exact: true }).click();
    await inSight(page, tile(page, '2 Little Ducks'));

    // Short lists and New! have no button.
    await tab(page, 'New!');
    await expect(page.getByRole('button', { name: 'A–Z' })).toHaveCount(0);
    await tab(page, 'Artists');
    await expect(page.getByRole('button', { name: 'A–Z' })).toHaveCount(0);
  } finally {
    await close();
  }
});

/** Stand in for what the app's main side answers on a channel. */
const answer = (app: Awaited<ReturnType<typeof setUp>>['app'], channel: string, script: string) =>
  app.evaluate(
    ({ ipcMain }, [channel, script]) => {
      ipcMain.removeHandler(channel!);
      ipcMain.handle(channel!, new Function(script!) as () => unknown);
    },
    [channel, script],
  );

test('search finds what is saved, with typos, and with the music gone', async () => {
  const { page, app, music, close } = await setUp();
  try {
    await tab(page, 'Search');
    const box = page.getByLabel('Search', { exact: true });
    await box.fill('dinasaur');
    await expect(tile(page, 'Dinosaur Stomp')).toBeVisible();

    renameSync(music, `${music}-away`);
    await box.fill('eclair');
    await expect(tile(page, 'Éclair')).toBeVisible();
    await expect(page.locator('.error')).toHaveCount(0);

    await answer(
      app,
      'library:search',
      `return { ok: false, error: { code: 'unreachable', message: 'gone' } };`,
    );
    await box.fill('tractor');
    await expect(page.getByText(/^Songs can't be searched right now/)).toBeVisible();
    await expect(tile(page, 'The Tractor Song')).toBeVisible();
    await expect(page.locator('.error')).toHaveCount(0);
    await box.fill('xyzzy');
    await expect(
      page.getByText('Nothing found for “xyzzy” in the music Tune Loader remembers.'),
    ).toBeVisible();
  } finally {
    await close();
  }
});

test('what the server answers late goes underneath', async () => {
  const { page, app, close } = await setUp();
  try {
    await tab(page, 'Search');
    const extra = {
      source: 'folder',
      serverId: 's',
      id: 'late-1',
      name: 'Only On The Server',
      sortName: 'only on the server',
      albumArtist: 'Friends',
      albumArtistIds: [],
    };
    await answer(
      app,
      'library:search',
      `return new Promise((done) => setTimeout(() => done({ ok: true, value: {
        albums: [${JSON.stringify(extra)}], artists: [], tracks: [] } }), 1500));`,
    );
    await page.getByLabel('Search', { exact: true }).fill('friends');
    const artist = tile(page, 'Friends');
    await expect(artist).toBeVisible();
    await settled(page);
    await expect(tile(page, 'Only On The Server')).toHaveCount(0);
    const before = await top(artist);
    await expect(tile(page, 'Only On The Server')).toBeVisible();
    expect(await top(artist)).toBe(before);
    await expect(heading(page, 'More albums')).toBeVisible();
  } finally {
    await close();
  }
});

test('a rename that fails keeps the old name', async () => {
  const { page, app, close } = await setUp();
  try {
    await tab(page, 'Playlists');
    await press(page, 'New playlist');
    await press(page, /Bedtime/);
    const title = heading(page, '📜 🌙 Bedtime');
    await expect(title).toBeVisible();
    // Escape in the rename form only leaves the form.
    await press(page, /Rename/);
    await page.getByRole('button', { name: 'Save' }).focus();
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('New name')).toHaveCount(0);
    await expect(title).toBeVisible();

    await answer(
      app,
      'library:edit-playlist',
      `return { ok: false, error: { code: 'unreachable', message: 'gone' } };`,
    );
    await press(page, /Rename/);
    await page.getByLabel('New name').fill('Something else');
    await press(page, 'Save');
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(title).toBeVisible();
    await expect(heading(page, /Something else/)).toHaveCount(0);
  } finally {
    await close();
  }
});
