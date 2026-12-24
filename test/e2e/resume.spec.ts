import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { devCreds, launch, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds, 'needs `npm run dev:jellyfin`');

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Every music file on the card is in the manifest, complete, and listed once. */
function expectCleanCard(card: string): void {
  const manifest = JSON.parse(
    readFileSync(join(card, '.offline-syncer', 'manifest.json'), 'utf8'),
  ) as {
    files: { path: string; size: number }[];
    artwork?: { path: string }[];
    inProgress: unknown;
  };
  expect(manifest.inProgress).toBeNull();
  const onCard = walk(join(card, 'Music')).map((p) => relative(card, p).split('\\').join('/'));
  const paths = manifest.files.map((f) => f.path).sort();
  const art = (manifest.artwork ?? []).map((f) => f.path);
  expect(art).toHaveLength(1);
  expect(onCard.sort()).toEqual([...paths, ...art].sort());
  expect(new Set(paths).size).toBe(paths.length);
  for (const f of manifest.files) expect(statSync(join(card, f.path)).size).toBe(f.size);
  expect(paths.length).toBeGreaterThan(1);
}

async function startLoading(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Ava/ }).click();
  await expect(page.getByRole('button', { name: /Ava's card/ })).toBeVisible();
  await page.getByRole('button', { name: /Happy Songs/ }).click();
  await page.getByRole('button', { name: 'Put on my card' }).click();
  await page.getByRole('button', { name: '← Back' }).click();
  await page.getByRole('button', { name: /Load my card \(1\)/ }).click();
  // Wait until a song after the first is being written. Any of them will do: one exact count is
  // on screen too briefly to count on.
  await expect(page.getByText(/^[123] of 4 songs$/)).toBeVisible({ timeout: 60_000 });
}

const slow = { TUNE_LOADER_TEST_COPY_DELAY_MS: '1500' };

test('pulling the card out mid-song pauses, and putting it back finishes the load', async () => {
  test.setTimeout(180_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const pulled = join(userData, 'card-in-pocket');
  const { page, close } = await launch({
    userData,
    fakeCards: [card],
    // Each card write pauses after creating the file, so the card can be pulled mid-file.
    env: slow,
  });
  try {
    await setUpKids(page, creds!);
    mkdirSync(card);
    await startLoading(page);
    renameSync(card, pulled);
    await expect(page.getByRole('heading', { name: "Put Ava's card back in" })).toBeVisible({
      timeout: 20_000,
    });

    renameSync(pulled, card);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 90_000 });

    expectCleanCard(card);
  } finally {
    await close();
  }
});

test('quitting mid-load offers to finish it next time', async () => {
  test.setTimeout(180_000);
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const card = join(userData, 'fake-card');
  const first = await launch({ userData, keep: true, fakeCards: [card], env: slow });
  await setUpKids(first.page, creds!);
  mkdirSync(card);
  await startLoading(first.page);
  await first.close(); // quit mid-file

  const { page, close } = await launch({ userData, fakeCards: [card] });
  try {
    await expect(page.getByText(/loading stopped before it was finished/)).toBeVisible({
      timeout: 20_000,
    });
    await page.getByRole('button', { name: '🚀 Finish loading' }).click();
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 90_000 });
    await page.getByRole('button', { name: 'Pick more music' }).click();
    await expect(page.getByText(/loading stopped before it was finished/)).toBeHidden();
    expectCleanCard(card);
  } finally {
    await close();
  }
});
