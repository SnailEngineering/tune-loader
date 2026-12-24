import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { devCreds, launch, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds || process.platform !== 'darwin', 'needs macOS and `npm run dev:jellyfin`');

test('macOS: a real FAT32 volume is detected, claimed, loaded and ejected', async () => {
  test.setTimeout(150_000);
  const dir = mkdtempSync(join(tmpdir(), 'realcard-'));
  const image = join(dir, 'card.dmg');
  const label = `TLE2E${process.pid % 10000}`;
  execFileSync('hdiutil', [
    'create',
    '-quiet',
    '-size',
    '160m',
    '-fs',
    'MS-DOS FAT32',
    '-volname',
    label,
    '-layout',
    'MBRSPUD',
    image,
  ]);
  let disk: string | null = null;
  const { page, close } = await launch({ realDevices: true });
  try {
    await setUpKids(page, creds!);
    const out = execFileSync('hdiutil', ['attach', '-nobrowse', image], { encoding: 'utf8' });
    disk = /\/dev\/(disk\d+)\s/.exec(out)?.[1] ?? null;
    const mount = /(\/Volumes\/\S+)\s*$/m.exec(out)![1]!;

    // If other cards are in the machine we get a picker; only ever touch our own image.
    const whose = page.getByRole('heading', { name: 'New card! Whose card is this?' });
    const picker = page.getByRole('heading', { name: 'Which card?' });
    await expect(whose.or(picker)).toBeVisible({ timeout: 10_000 });
    if (await picker.isVisible())
      await page.getByRole('button', { name: new RegExp(label) }).click();
    await expect(page.getByText(label)).toBeVisible();
    await page.getByRole('button', { name: /Ben/ }).click();
    await expect(page.getByRole('button', { name: /Ben's card/ })).toBeVisible();

    await page.getByRole('button', { name: /The Lion Story/ }).click();
    await page.getByRole('button', { name: 'Put on my card' }).click();
    await page.getByRole('button', { name: /Load my card \(1\)/ }).click();
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 90_000 });
    const albumDir = join(mount, 'Music', 'Lion Pride', 'The Lion Story (1994)');
    expect(readdirSync(albumDir).filter((f) => f.endsWith('.mp3')).length).toBeGreaterThan(0);
    expect(readdirSync(albumDir).filter((f) => f.startsWith('._'))).toEqual([]);
    await page.getByRole('button', { name: 'Pick more music' }).click();

    await page.getByRole('button', { name: /Take my card out/ }).click();
    await expect(page.getByText('You can take the card out now!')).toBeVisible({ timeout: 15_000 });
    expect(existsSync(mount)).toBe(false);
    disk = null;
  } finally {
    await close();
    if (disk) {
      try {
        execFileSync('diskutil', ['eject', disk], { stdio: 'ignore' });
      } catch {
        /* ignore */
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
