import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { song } from '../unit-helpers';
import { launch } from './helpers';

test.skip(process.platform !== 'darwin', 'needs macOS disk images');

/** Attach a small FAT32 volume, as a card reader or a player would show one. */
function attach(dir: string, label: string) {
  const image = join(dir, `${label}.dmg`);
  const make = ['create', '-quiet', '-size', '160m', '-fs', 'MS-DOS FAT32', '-volname', label];
  execFileSync('hdiutil', [...make, '-layout', 'MBRSPUD', image]);
  const out = execFileSync('hdiutil', ['attach', '-nobrowse', image], { encoding: 'utf8' });
  return {
    disk: /\/dev\/(disk\d+)\s/.exec(out)![1]!,
    mount: /(\/Volumes\/\S+)\s*$/m.exec(out)![1]!,
  };
}

test('macOS: new songs are read back from the card, and card and player come out together', async () => {
  test.setTimeout(90_000);
  const dir = mkdtempSync(join(tmpdir(), 'realcheck-'));
  const n = process.pid % 10000;
  const music = join(dir, 'music');
  for (const i of [1, 2, 3])
    song(music, `Band/Sunshine/${i}.mp3`, {
      title: `Song ${i}`,
      album: 'Sunshine',
      artist: 'Band',
      trackNumber: String(i),
    });
  const { page, close } = await launch({
    realDevices: true,
    env: { TUNE_LOADER_TEST_COPY_DELAY_MS: '1200' },
  });
  const volumes: ReturnType<typeof attach>[] = [];
  const press = (name: string | RegExp) => page.getByRole('button', { name }).first().click();
  try {
    await press(/Folder/);
    await page.getByLabel('Folder', { exact: true }).fill(music);
    await press('Use this folder');
    await page.getByLabel("Kid's name").fill('Ava');
    await press('Add kid');
    volumes.push(attach(dir, `TLC${n}`));
    await expect(page.getByRole('heading', { name: /Whose card is this/ })).toBeVisible();
    await press(/Ava/);
    await press(/Sunshine/);
    await press(/Put on my card/);

    // Spoil the first song once it is written, as a bad card would: the size stays right.
    const songs = join(volumes[0]!.mount, 'Music/Band/Sunshine');
    const first = join(songs, '01 - Song 1.mp3');
    await press(/Load my card/);
    await expect
      .poll(() => existsSync(join(songs, '02 - Song 2.mp3')), { timeout: 20_000 })
      .toBe(true);
    writeFileSync(first, Buffer.alloc(statSync(first).size, 0xff));
    const bad = page.getByRole('heading', { name: "This card isn't keeping your music" });
    await expect(bad).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("1 song didn't stay on the card", { exact: false })).toBeVisible();
    expect(readdirSync(songs).filter((f) => f.endsWith('.mp3'))).toEqual([
      '02 - Song 2.mp3',
      '03 - Song 3.mp3',
    ]);
    if (process.env['TUNE_LOADER_SHOT'])
      await page.screenshot({ path: process.env['TUNE_LOADER_SHOT'] });
    await press('OK');

    // It loads what was lost, and a good card passes without the screen jumping about.
    await press(/My card/);
    await press(/Finish loading/);
    await expect(page.getByRole('heading', { name: 'All done!' })).toBeVisible({ timeout: 30_000 });
    expect(existsSync(first)).toBe(true);

    volumes.push(attach(dir, `TLP${n}`));
    await expect
      .poll(() => page.evaluate('window.api.cards().then((c) => c.length)'), { timeout: 15_000 })
      .toBe(2);
    await press(/Take my card out/);
    await press(/Take out 2/);
    await expect(page.getByText('All safe! You can take them out now!')).toBeVisible({
      timeout: 20_000,
    });
    for (const v of volumes) expect(existsSync(v.mount)).toBe(false);
    volumes.length = 0;
  } finally {
    await close();
    for (const { disk } of volumes)
      try {
        execFileSync('diskutil', ['eject', disk], { stdio: 'ignore' });
      } catch {
        /* already out */
      }
    rmSync(dir, { recursive: true, force: true });
  }
});
