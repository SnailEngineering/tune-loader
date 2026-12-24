import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { devCreds, launch, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds, 'needs `npm run dev:jellyfin`');
// Elsewhere closing the window quits the app.
test.skip(process.platform !== 'darwin', 'Mac only');

/** Close the window, as the red button does, and open the app again. */
async function reopen(app: ElectronApplication, page: Page): Promise<Page> {
  await Promise.all([
    page.waitForEvent('close'),
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close()),
  ]);
  const [next] = await Promise.all([
    app.waitForEvent('window'),
    app.evaluate(({ app }) => void app.emit('activate')),
  ]);
  return next;
}

test('a window opened again still sees cards come in', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const { app, page, close } = await launch({ userData, fakeCards: [card] });
  try {
    await setUpKids(page, creds!);
    const again = await reopen(app, page);
    await expect(again.getByRole('heading', { name: 'Put your music card in!' })).toBeVisible();
    mkdirSync(card);
    await expect(again.getByRole('button', { name: /Ava/ })).toBeVisible();
  } finally {
    await close();
  }
});

test('closing the window leaves a load running, and opening it shows how it goes', async () => {
  test.setTimeout(120_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const { app, page, close } = await launch({
    userData,
    fakeCards: [card],
    env: { TUNE_LOADER_TEST_COPY_DELAY_MS: '1500' },
  });
  try {
    await setUpKids(page, creds!);
    mkdirSync(card);
    await page.getByRole('button', { name: /Ava/ }).click();
    await page.getByRole('button', { name: /Happy Songs/ }).click();
    await page.getByRole('button', { name: 'Put on my card' }).click();
    await page.getByRole('button', { name: '← Back' }).click();
    await page.getByRole('button', { name: /Load my card \(1\)/ }).click();
    await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

    const again = await reopen(app, page);
    await expect(again.getByRole('button', { name: 'Stop' })).toBeVisible();
    await expect(again.getByRole('heading', { name: 'All done!' })).toBeVisible({
      timeout: 60_000,
    });
    expect(existsSync(join(card, 'Music', 'Sunny Band', 'Happy Songs (2019)'))).toBe(true);
  } finally {
    await close();
  }
});

for (const answer of ['stay', 'quit'] as const) {
  test(`quitting during a load asks first: ${answer}`, async () => {
    test.setTimeout(120_000);
    const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
    const card = join(userData, 'fake-card');
    const { app, page, close } = await launch({
      userData,
      fakeCards: [card],
      env: { TUNE_LOADER_TEST_COPY_DELAY_MS: '1500', TUNE_LOADER_TEST_QUIT_ANSWER: answer },
    });
    try {
      await setUpKids(page, creds!);
      mkdirSync(card);
      await page.getByRole('button', { name: /Ava/ }).click();
      await page.getByRole('button', { name: /Happy Songs/ }).click();
      await page.getByRole('button', { name: 'Put on my card' }).click();
      await page.getByRole('button', { name: '← Back' }).click();
      await page.getByRole('button', { name: /Load my card \(1\)/ }).click();
      await expect(page.getByText(/^[123] of 4 songs$/)).toBeVisible();

      const gone = app.waitForEvent('close');
      await app.evaluate(({ app }) => app.quit());
      if (answer === 'stay') {
        await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({
          timeout: 60_000,
        });
      } else {
        await gone;
        const list = readFileSync(join(card, '.offline-syncer', 'manifest.json'), 'utf8');
        // Tidied up before going: nothing left half written.
        expect((JSON.parse(list) as { inProgress: unknown }).inProgress).toBeNull();
      }
    } finally {
      await close().catch(() => undefined);
    }
  });
}
