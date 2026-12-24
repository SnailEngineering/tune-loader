import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from '@playwright/test';
import { devCreds, launch, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds, 'needs `npm run dev:jellyfin`');

test('insert a new card, claim it for a kid, browse as them, eject, re-insert', async () => {
  test.setTimeout(60_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const { page, close } = await launch({ userData, fakeCards: [card] });
  try {
    await setUpKids(page, creds!);

    mkdirSync(card); // "insert" the card
    await expect(page.getByRole('heading', { name: 'New card! Whose card is this?' })).toBeVisible({
      timeout: 5000,
    });
    await page.getByRole('button', { name: /Ben/ }).click();

    await expect(page.getByRole('button', { name: /Ben's card/ })).toBeVisible();
    await expect(page.getByTestId('card-info')).toContainText('GB free');
    await expect(page.getByRole('button', { name: /Late Night/ })).toBeVisible();

    const manifest = JSON.parse(
      readFileSync(join(card, '.offline-syncer', 'manifest.json'), 'utf8'),
    );
    expect(manifest.owner.name).toBe('Ben');
    expect(existsSync(join(card, '.offline-syncer', 'README.txt'))).toBe(true);

    await page.getByRole('button', { name: /Take my card out/ }).click();
    await expect(page.getByText('You can take the card out now!')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();

    // Pull the card out, wait for the watcher to notice, put it back: it opens as Ben's card.
    renameSync(card, `${card}-out`);
    await page.waitForTimeout(2500);
    renameSync(`${card}-out`, card);
    await expect(page.getByRole('button', { name: /Ben's card/ })).toBeVisible({ timeout: 5000 });
  } finally {
    await close();
  }
});
