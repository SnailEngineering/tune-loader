import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { copyFixture } from '../unit-helpers';
import { launch } from './helpers';

/** A kid on a folder of music: no server needed. */
async function folderKid(page: Page, music = resolve('test/fixtures/music')) {
  await page.getByRole('button', { name: /Folder/ }).click();
  await page.getByLabel('Folder', { exact: true }).fill(music);
  await page.getByRole('button', { name: 'Use this folder' }).click();
  await page.getByLabel("Kid's name").fill('Ava');
  await page.getByRole('button', { name: 'Add kid' }).click();
  await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
  await page.getByRole('button', { name: 'Grown-ups' }).click();
}

test('removing a kid, a music folder or the PIN asks first', async () => {
  const { page, close } = await launch();
  try {
    await folderKid(page);
    const ava = page.getByRole('listitem').filter({ hasText: 'Ava' });

    await ava.getByRole('button', { name: 'Remove' }).click();
    await expect(ava).toContainText("Remove Ava? The music on Ava's cards stays.");
    await expect(ava.getByRole('button', { name: 'No, keep' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(ava.getByRole('button', { name: 'Remove' })).toBeFocused();
    await ava.getByRole('button', { name: 'Remove' }).click();
    await ava.getByRole('button', { name: 'No, keep' }).click();
    await expect(ava).toContainText('all the music');

    // A folder a kid still uses stays, and says why.
    const source = page.getByRole('listitem').filter({ hasText: 'Folder' }).last();
    await source.getByRole('button', { name: 'Remove' }).click();
    await source.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(page.getByRole('alert')).toContainText('A kid still uses this music.');

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: '🔒 Set a PIN' }).click();
    for (let i = 0; i < 2; i++) {
      await page.keyboard.type('2468');
      await page.keyboard.press('Enter');
    }
    await page.getByRole('button', { name: 'Remove PIN' }).click();
    await expect(page.getByText('Then anyone can open this screen.')).toBeVisible();
    await page.getByRole('button', { name: 'No, keep' }).click();
    await expect(page.getByRole('button', { name: '🔒 Change PIN' })).toBeVisible();
    await page.getByRole('button', { name: 'Remove PIN' }).click();
    await page.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(page.getByRole('button', { name: '🔒 Set a PIN' })).toBeVisible();
    await page.getByRole('button', { name: '← Back' }).click();
    await expect(page.getByText('No PIN yet: anyone can open this screen.')).toBeVisible();

    await ava.getByRole('button', { name: 'Remove' }).click();
    await ava.getByRole('button', { name: 'Yes, remove' }).click();
    // With no kid left, the next thing is to add one.
    await expect(page.getByRole('heading', { name: 'Add a kid' })).toBeVisible();
  } finally {
    await close();
  }
});

test('an address without http:// is tried with https, and http only when asked', async () => {
  // A plain-http server that says it is Jellyfin, and counts what reaches it.
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(req.url!);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ Id: 'e2e-server', ServerName: 'Den', Version: '12.0.0' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = `localhost:${(server.address() as AddressInfo).port}`;
  const { page, close } = await launch();
  try {
    await page.getByRole('button', { name: /Jellyfin/ }).click();
    const field = page.getByLabel('Jellyfin address');
    await field.fill(address);
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByRole('alert')).toHaveText("That server didn't answer with https.");
    await expect(page.getByText("http:// isn't encrypted")).toBeVisible();
    expect(asked).toEqual([]);

    await page.getByRole('button', { name: 'Try http:// instead' }).click();
    await expect(page.getByRole('heading', { name: 'Add a kid' })).toBeVisible();
    expect(asked).toContain('/System/Info/Public');
  } finally {
    await close();
    server.closeAllConnections();
    server.close();
  }
});

test('a song that fails is named, and the log can be asked for', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const music = join(userData, 'music');
  copyFixture('tone.mp3', music, 'Band/Album/01 Sunrise.mp3');
  writeFileSync(join(music, 'Band/Album/02 Broken.mp3'), 'not really a song');
  const { app, page, close } = await launch({ userData, fakeCards: [card] });
  try {
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as unknown as { opened: string[] }).opened = opened;
      shell.openPath = async (path) => (opened.push(path), '');
    });
    await folderKid(page, music);
    await page.getByRole('button', { name: 'Done' }).click();
    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();
    await page.locator('.tile', { hasText: 'Album' }).click();
    await page.getByRole('button', { name: 'Put on my card' }).click();
    await page.getByRole('button', { name: '← Back' }).click();
    await page.getByRole('button', { name: /Load my card \(1\)/ }).click();
    await expect(page.getByRole('heading', { name: 'Mostly done!' })).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByText("Couldn't copy: Broken.")).toBeVisible();
    await page.getByRole('button', { name: 'Pick more music' }).click();

    renameSync(card, join(userData, 'card-taken-out'));
    await page.getByRole('button', { name: 'Grown-ups' }).click();
    await expect(page.getByText("Last load: 1 song couldn't be copied.")).toBeVisible();
    await expect(page.getByText("Broken (Album): the download didn't work")).toBeVisible();
    await page.getByRole('button', { name: 'Open the log' }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    // A test run opens nothing.
    expect(
      await app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened),
    ).toEqual([]);
    expect(readFileSync(join(userData, 'logs', 'main.log'), 'utf8')).toContain('sync: 1 failed');
  } finally {
    await close();
  }
});
