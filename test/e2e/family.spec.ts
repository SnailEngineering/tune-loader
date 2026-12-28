import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { copyFixture } from '../unit-helpers';
import { launch } from './helpers';

/** Everything on the card but its list, by content. */
const files = (card: string) =>
  Object.fromEntries(
    readdirSync(card, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && !e.parentPath.includes('.offline-syncer'))
      .map((e) => {
        const path = join(e.parentPath, e.name);
        return [path, createHash('sha1').update(readFileSync(path)).digest('hex')];
      }),
  );

test('a kid is renamed, and a card claimed for the wrong kid is handed over', async () => {
  test.setTimeout(90_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const out = join(userData, 'card-taken-out');
  const music = join(userData, 'music');
  copyFixture('tone.mp3', music, 'Little/Band/Lullabies/01 Sleep.mp3');
  copyFixture('tone.mp3', music, 'Big/Other/Rockets/01 Launch.mp3');
  const { page, close } = await launch({ userData, fakeCards: [card] });
  const press = (name: string | RegExp) => page.getByRole('button', { name }).click();
  const kid = (name: string) => page.getByRole('listitem').filter({ hasText: name }).first();
  const addKid = async (name: string, folder: string) => {
    await page.getByLabel("Kid's name").fill(name);
    await page.getByLabel('Only some folders').check();
    await page.getByLabel(folder, { exact: true }).check();
    await press('Add kid');
  };
  try {
    await press(/Folder/);
    await page.getByLabel('Folder', { exact: true }).fill(music);
    await press('Use this folder');
    await addKid('Ava', 'Little');
    // The first kid leads on to the cards; a later one back to Grown-ups.
    await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
    await press('Grown-ups');
    await press('Add a kid');
    // The new kid starts with a picture of their own.
    await expect(page.getByRole('button', { name: 'fox' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await addKid('Ben', 'Big');

    await kid('Ava').getByRole('button', { name: 'Change' }).click();
    await expect(page.getByRole('heading', { name: 'Change Ava' })).toBeVisible();
    await page.getByLabel("Kid's name").fill('Bea');
    await press('color #7B3FE4');
    await press('Save');
    await expect(kid('Bea')).toContainText('Little');
    await press('Done');

    mkdirSync(card);
    await press(/Bea/);
    await page.locator('.tile', { hasText: 'Lullabies' }).click();
    await press('Put on my card');
    await press('← Back');
    await press(/Load my card \(1\)/);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 60_000 });
    await press('Pick more music');
    const loaded = files(card);

    renameSync(card, out);
    await press('Grown-ups');
    renameSync(out, card);
    await expect(page.getByText("Bea's card")).toBeVisible();
    await press('Change whose card this is');
    await press(/Ben/);
    await expect(page.getByText('Make this Ben’s card?')).toBeVisible();
    await press('Yes, it’s Ben’s');
    await expect(page.getByText("Ben's card")).toBeVisible();
    expect(files(card)).toEqual(loaded);
    await press('Done');

    await expect(page.getByRole('button', { name: /Ben's card/ })).toBeVisible();
    await page.locator('.tile', { hasText: 'Rockets' }).click();
    await press('Put on my card');
    await press('← Back');
    await press(/Load my card \(1\)/);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 60_000 });
    await press('Pick more music');
    const after = files(card);
    expect(after).toMatchObject(loaded);
    expect(Object.keys(after).some((f) => f.includes('Rockets'))).toBe(true);
  } finally {
    await close();
  }
});
