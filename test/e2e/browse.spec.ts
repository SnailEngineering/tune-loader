import { expect, test } from '@playwright/test';
import { devCreds, launch, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds, 'needs `npm run dev:jellyfin`');

test('browse-only: covers, album page, search, switching kids', async () => {
  const { page, close } = await launch();
  try {
    await setUpKids(page, creds!);
    await page.getByRole('button', { name: 'Just look around' }).click();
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
    await page.getByRole('button', { name: /^Lion Pride/ }).click();
    await expect(page.getByRole('heading', { name: 'Lion Pride' })).toBeVisible();
    await expect(page.getByRole('button', { name: /The Lion Story/ })).toBeVisible();
    await page.getByRole('button', { name: '← Back' }).click();
    await expect(page.getByLabel('Search')).toHaveValue('lion');
    await expect(page.getByRole('heading', { name: 'Artists' })).toBeVisible();

    await page.getByRole('button', { name: /Ava's music/ }).click();
    await page.getByRole('button', { name: /Ben/ }).click();
    await expect(page.getByRole('button', { name: /Late Night/ })).toBeVisible();
    await page.getByRole('button', { name: /Playlists/ }).click();
    await expect(page.getByRole('button', { name: /Car Songs/ })).toBeVisible();
  } finally {
    await close();
  }
});
