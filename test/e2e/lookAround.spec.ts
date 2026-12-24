import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

/** Screens between cards must never leave a kid stuck (folder music: no server needed). */
async function start(volumes: Record<string, object> = {}, cards = ['card']) {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const paths = cards.map((c) => join(userData, c));
  song(join(userData, 'music'), 'Band/Sunshine/01 - One.mp3');
  const l = await launch({
    userData,
    fakeCards: paths,
    env: {
      OFFLINE_SYNCER_FAKE_VOLUMES: JSON.stringify(
        Object.fromEntries(Object.entries(volumes).map(([c, v]) => [join(userData, c), v])),
      ),
    },
  });
  const { page } = l;
  await page.getByRole('button', { name: /Folder/ }).click();
  await page.getByLabel('Folder', { exact: true }).fill(join(userData, 'music'));
  await page.getByRole('button', { name: 'Use this folder' }).click();
  await page.getByLabel("Kid's name").fill('Ava');
  await page.getByRole('button', { name: 'Add kid' }).click();
  return { ...l, userData, paths };
}

const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });
const press = (page: Page, name: string | RegExp) => page.getByRole('button', { name }).click();

test('a card put in while looking around opens, and so does one put back after eject', async () => {
  const { page, close, userData, paths } = await start();
  const card = paths[0]!;
  try {
    const insert = heading(page, 'Put your music card in!');
    await expect(insert).toBeVisible();
    await press(page, 'Just look around');
    await press(page, 'Back');
    await expect(insert).toBeVisible();

    await press(page, 'Just look around');
    await press(page, /Ava/);
    await expect(page.getByRole('button', { name: /Sunshine/ })).toBeVisible();
    mkdirSync(card);
    await expect(heading(page, /Whose card is this/)).toBeVisible();
    await press(page, /Ava/);
    await expect(page.getByRole('button', { name: /Ava's card/ })).toBeVisible();

    await press(page, /Take my card out/);
    await expect(insert).toBeVisible();
    // Out and in again: a new folder with the same things in it.
    const copy = join(userData, 'copy');
    cpSync(card, copy, { recursive: true });
    rmSync(card, { recursive: true });
    renameSync(copy, card);
    await expect(page.getByRole('button', { name: /Ava's card/ })).toBeVisible();
    await expect(heading(page, 'Which card?')).toHaveCount(0);
  } finally {
    await close();
  }
});

test('a drive that is too big is left out of the way', async () => {
  const { page, close, paths } = await start({ backup: { sizeBytes: 4e12 } }, ['card', 'backup']);
  try {
    mkdirSync(paths[1]!);
    await expect(page.getByText("can't be a music card: this drive is too big")).toBeVisible();
    await expect(heading(page, 'Put your music card in!')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Just look around' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Grown-ups' })).toBeVisible();

    mkdirSync(paths[0]!);
    await expect(heading(page, /Whose card is this/)).toBeVisible();
    await press(page, /Ava/);
    await expect(page.getByRole('button', { name: /Ava's card/ })).toBeVisible();
  } finally {
    await close();
  }
});

test('a locked card has a way out, and back', async () => {
  const { page, close, paths } = await start({ card: { writable: false } });
  try {
    mkdirSync(paths[0]!);
    const locked = heading(page, "This card can't be used yet");
    await expect(locked).toBeVisible();
    await press(page, 'Just look around');
    await press(page, 'Back');
    await expect(locked).toBeVisible();
  } finally {
    await close();
  }
});

test('a card that cannot be opened or read says why, and can be tried again', async () => {
  const { app, page, close, userData, paths } = await start();
  const card = paths[0]!;
  /** Make one of the app's calls fail, or (no code) work again. */
  const fail = (channel: string, code?: string) =>
    app.evaluate(
      ({ ipcMain }, { channel, code }) => {
        type Handler = (...args: unknown[]) => unknown;
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
          ._invokeHandlers;
        const kept = globalThis as unknown as Record<string, Handler>;
        kept[channel] ??= handlers.get(channel)!;
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (...args) =>
          code ? { ok: false, error: { code, message: code } } : kept[channel]!(...args),
        );
      },
      { channel, code },
    );
  /** Take the card out and put it in again. */
  const reinsert = () => {
    const copy = join(userData, 'copy');
    cpSync(card, copy, { recursive: true });
    rmSync(card, { recursive: true });
    renameSync(copy, card);
  };
  try {
    mkdirSync(card);
    await press(page, /Ava/);
    await press(page, /Take my card out/);
    await expect(heading(page, 'Put your music card in!')).toBeVisible();

    await fail('cards:select', 'unauthorized');
    reinsert();
    await expect(page.getByText('Ava needs to sign in again')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Just look around' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Grown-ups' })).toBeVisible();

    await fail('cards:select', 'internal');
    await press(page, 'Just look around');
    await press(page, 'Back');
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await fail('cards:select');
    await fail('card:contents', 'internal');
    await press(page, 'Try again');
    await page.locator('.tab', { hasText: 'My card' }).click();
    await expect(page.getByText("Couldn't read your card")).toBeVisible();
    await fail('card:contents');
    await press(page, 'Try again');
    await expect(page.getByText('Nothing picked yet')).toBeVisible();
  } finally {
    await close();
  }
});
