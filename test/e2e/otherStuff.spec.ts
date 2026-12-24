import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { devCreds, launch, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds, 'needs `npm run dev:jellyfin`');

test('a kid takes foreign music and a loose file off, changes their mind on one', async () => {
  test.setTimeout(120_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const { page, close } = await launch({ userData, fakeCards: [card] });
  try {
    await setUpKids(page, creds!);
    mkdirSync(join(card, 'From Grandma', 'Lullabies'), { recursive: true });
    writeFileSync(join(card, 'From Grandma', 'Lullabies', '01 Hush.mp3'), 'not really mp3');
    writeFileSync(join(card, 'From Grandma', 'Lullabies', '02 Sleep.mp3'), 'not really mp3');
    writeFileSync(join(card, 'drawing.png'), 'png');
    mkdirSync(join(card, 'System Volume Information'));
    writeFileSync(join(card, 'System Volume Information', 'IndexerVolumeGuid'), 'x');

    await page.getByRole('button', { name: /Ava/ }).click();
    await page.getByRole('button', { name: /My card/ }).click();
    const other = page.getByRole('region', { name: 'Other stuff on my card' });
    await expect(other.getByText('Lullabies')).toBeVisible();
    await expect(other.getByText('drawing.png')).toBeVisible();
    await expect(other.getByText(/System Volume/)).toHaveCount(0);

    const row = (name: string) => other.getByRole('listitem').filter({ hasText: name });
    await row('Lullabies').getByRole('button', { name: 'Take off' }).click();
    await row('drawing.png').getByRole('button', { name: 'Take off' }).click();
    await expect(row('drawing.png')).toContainText('Coming off');
    await row('drawing.png').getByRole('button', { name: 'Keep it' }).click();
    await expect(row('Lullabies')).toContainText('Coming off');

    await page
      .getByRole('button', { name: /Load my card \(1\)/ })
      .first()
      .click();
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('2 taken off')).toBeVisible();
    await page.getByRole('button', { name: 'Pick more music' }).click();

    expect(existsSync(join(card, 'From Grandma'))).toBe(false);
    expect(existsSync(join(card, 'drawing.png'))).toBe(true);
    expect(existsSync(join(card, 'System Volume Information', 'IndexerVolumeGuid'))).toBe(true);
    await expect(other.getByText('drawing.png')).toBeVisible();
    await expect(other.getByText('Lullabies')).toHaveCount(0);
  } finally {
    await close();
  }
});
