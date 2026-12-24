import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { TuneLoaderApi } from '../../src/shared/ipc';
import { devCreds, launch, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds, 'needs `npm run dev:jellyfin`');

async function typePin(page: Page, pin: string) {
  for (const d of pin) await page.getByRole('button', { name: d, exact: true }).click();
  await page.getByRole('button', { name: 'OK', exact: true }).click();
}

test('the grown-ups PIN guards settings, locks out after 5 tries, and is enforced in main', async () => {
  test.setTimeout(120_000);
  const { page, userData, close } = await launch();
  try {
    await setUpKids(page, creds!);

    // Set a PIN (typed twice).
    await page.getByRole('button', { name: 'Grown-ups' }).click();
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: '🔒 Set a PIN' }).click();
    await typePin(page, '2468');
    await expect(page.getByRole('heading', { name: 'Type it again' })).toBeVisible();
    await typePin(page, '2468');
    await expect(page.getByRole('button', { name: '🔒 Change PIN' })).toBeVisible();
    const settings = readFileSync(join(userData, 'settings.json'), 'utf8');
    expect(settings).toContain('"scrypt"');
    expect(settings).not.toContain('2468');
    await page.getByRole('button', { name: '← Back' }).click();
    await page.getByRole('button', { name: 'Done' }).click();

    // A kid can't skip the pad by calling main directly.
    const state = await page.evaluate(() =>
      (globalThis as unknown as { api: TuneLoaderApi }).api.getState(),
    );
    const sneaky = await page.evaluate(
      (id) => (globalThis as unknown as { api: TuneLoaderApi }).api.removeKid(id),
      state.profiles[0]!.id,
    );
    expect(sneaky).toMatchObject({ ok: false, error: { code: 'parent-locked' } });

    // Wrong PIN, then the right one (typed on the keyboard).
    await page.getByRole('button', { name: 'Grown-ups' }).click();
    await expect(page.getByRole('heading', { name: 'Grown-ups PIN' })).toBeVisible();
    await typePin(page, '1111');
    await expect(page.getByText("That's not the PIN.")).toBeVisible();
    await page.keyboard.type('2468');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Grown-ups', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Done' }).click();

    // Five wrong tries close the pad, even for the right PIN.
    await page.getByRole('button', { name: 'Grown-ups' }).click();
    for (let i = 0; i < 5; i++) await typePin(page, '0000');
    await expect(page.getByText(/Too many tries/)).toBeVisible();
    const wait = page.getByText(/Wait \d+ seconds?/);
    const secondsLeft = async () => Number(/Wait (\d+)/.exec((await wait.textContent())!)![1]);
    const first = await secondsLeft();
    await expect.poll(secondsLeft).toBeLessThan(first);
    await expect(page.getByRole('button', { name: '2', exact: true })).toBeDisabled();
    const locked = await page.evaluate(() =>
      (globalThis as unknown as { api: TuneLoaderApi }).api.unlockParent('2468'),
    );
    expect(locked).toMatchObject({ ok: true, value: { unlocked: false } });
  } finally {
    await close();
  }
});
