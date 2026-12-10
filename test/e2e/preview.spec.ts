import { expect, test } from '@playwright/test';
import { devCreds, launch, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds, 'needs `npm run dev:jellyfin`');

test('a kid previews a FLAC song and an MP3 song through jfaudio://', async () => {
  test.setTimeout(60_000);
  const { page, close } = await launch();
  try {
    await setUpKids(page, creds!);
    await page.getByRole('button', { name: 'Just look around' }).click();
    await page.getByRole('button', { name: /Ava/ }).click();

    // Happy Songs is FLAC in the fixture library.
    await page.getByRole('button', { name: /Happy Songs/ }).click();
    await page.getByRole('button', { name: 'Play Jump Around' }).click();
    const bar = page.getByRole('region', { name: 'Now playing' });
    await expect(bar).toContainText('Jump Around');
    await expect(page.getByRole('button', { name: 'Pause Jump Around' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(bar).not.toContainText("Can't play");

    // The Lion Story is MP3.
    await page.getByRole('button', { name: '← Back' }).click();
    await page.getByRole('button', { name: /The Lion Story/ }).click();
    await page.getByRole('button', { name: 'Play Roar Loud' }).click();
    await expect(page.getByRole('button', { name: 'Pause Roar Loud' })).toBeVisible({
      timeout: 15_000,
    });

    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByRole('button', { name: 'Play Roar Loud' })).toBeVisible();
    await bar.getByRole('button', { name: 'Stop' }).click();
    await expect(bar).toHaveCount(0);
  } finally {
    await close();
  }
});
