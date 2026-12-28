import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { devCreds, launch, type DevCreds } from './helpers';

const creds = (await devCreds()) as (DevCreds & { admin: DevCreds['kids'][number] }) | null;
test.skip(!creds, 'needs `npm run dev:jellyfin`');

test('the very first kid keeps the page about their account, though their card is in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tune-loader-card-'));
  const card = join(dir, 'CARD');
  const { page, close } = await launch({ fakeCards: [card] });
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
  // An administrator's account is one that is warned about.
  const addKid = async () => {
    await page.getByLabel("Kid's name").fill('Ava');
    await page.getByLabel('Their Jellyfin username').fill(creds!.admin.name);
    await page.getByLabel('Their Jellyfin password').fill(creds!.admin.password);
    await press('Add kid');
  };
  const warned = page.getByRole('heading', { name: 'Kid added, but check this' });
  try {
    await page.getByRole('button', { name: /Jellyfin/ }).click();
    await page.getByLabel('Jellyfin address').fill(creds!.server);
    await press('Connect');
    await addKid();
    await press('OK');
    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();
    await expect(page.getByRole('button', { name: 'Take my card out' })).toBeVisible();

    // Back to no kid at all, then the card that was theirs goes in again.
    renameSync(card, `${card}.out`);
    await press('Grown-ups');
    const kid = page.getByRole('listitem').filter({ hasText: 'Ava' });
    await kid.getByRole('button', { name: 'Remove' }).click();
    await kid.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(page.getByRole('heading', { name: 'Add a kid' })).toBeVisible();
    renameSync(`${card}.out`, card);
    await addKid();
    await expect(warned).toBeVisible();
    // The card is theirs again: give the screen the time to hear it.
    await page.waitForTimeout(1000);
    await expect(warned).toBeVisible();
    await press('OK');
    await expect(page.getByRole('button', { name: 'Take my card out' })).toBeVisible();
  } finally {
    await close();
    rmSync(dir, { recursive: true, force: true });
  }
});
