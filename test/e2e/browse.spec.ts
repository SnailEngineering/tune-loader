import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch } from './helpers';

interface Creds {
  server: string;
  kids: { name: string; password: string }[];
}

const credsFile = resolve('.dev/jellyfin/credentials.json');
const creds: Creds | null = existsSync(credsFile)
  ? JSON.parse(readFileSync(credsFile, 'utf8'))
  : null;
const serverUp = creds
  ? await fetch(`${creds.server}/System/Info/Public`, { signal: AbortSignal.timeout(2000) }).then(
      (r) => r.ok,
      () => false,
    )
  : false;

test.skip(!serverUp, 'needs `npm run dev:jellyfin`');

test('set up two kids, browse covers, open an album, search, switch kids', async () => {
  const { page, close } = await launch();
  try {
    await page.getByLabel('Jellyfin address').fill(creds!.server);
    await page.getByRole('button', { name: 'Connect' }).click();

    for (const [i, display] of ['Ava', 'Ben'].entries()) {
      if (i > 0) {
        await page.getByRole('button', { name: 'Grown-ups' }).click();
        await page.getByRole('button', { name: 'Add a kid' }).click();
      }
      await expect(page.getByRole('heading', { name: 'Add a kid' })).toBeVisible();
      await page.getByLabel("Kid's name").fill(display);
      await page.getByRole('button', { name: i ? 'owl' : 'fox' }).click();
      await page.getByLabel('Their Jellyfin username').fill(creds!.kids[i]!.name);
      await page.getByLabel('Their Jellyfin password').fill(creds!.kids[i]!.password);
      await page.getByRole('button', { name: 'Add kid' }).click();
      await expect(page.getByRole('heading', { name: "Who's loading music?" })).toBeVisible();
    }

    await page.getByRole('button', { name: /Ava/ }).click();
    await expect(page.getByRole('button', { name: /Ava's music/ })).toBeVisible();
    const lion = page.getByRole('button', { name: /The Lion Story/ });
    await expect(lion).toBeVisible();
    await expect(page.getByRole('button', { name: /Late Night/ })).toHaveCount(0);

    // Covers load through jfimg:// (the token stays in main).
    const img = lion.locator('img');
    await expect(img).toHaveAttribute('src', /^jfimg:\/\/cover\//);
    await expect
      .poll(() => img.evaluate((el) => (el as unknown as { naturalWidth: number }).naturalWidth))
      .toBeGreaterThan(0);

    await lion.click();
    await expect(page.getByRole('heading', { name: 'The Lion Story' })).toBeVisible();
    await expect(page.getByText('Roar Loud')).toBeVisible();
    await page.getByRole('button', { name: '← Back' }).click();

    await page.getByRole('button', { name: /Search/ }).click();
    await page.getByLabel('Search').fill('lion');
    await expect(page.getByRole('heading', { name: 'Albums' })).toBeVisible();
    await expect(page.getByText('🎤 Lion Pride')).toBeVisible();

    await page.getByRole('button', { name: /Ava's music/ }).click();
    await page.getByRole('button', { name: /Ben/ }).click();
    await expect(page.getByRole('button', { name: /Late Night/ })).toBeVisible();
    await page.getByRole('button', { name: /Playlists/ }).click();
    await expect(page.getByRole('button', { name: /Car Songs/ })).toBeVisible();
  } finally {
    await close();
  }
});
