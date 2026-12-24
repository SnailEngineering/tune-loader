import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch } from './helpers';

/**
 * Smoke test for a packaged build (PLAN Phase 6). Opt-in: set TUNE_LOADER_PACKAGED to the app
 * binary, e.g. `release/mac-universal/Tune Loader.app/Contents/MacOS/Tune Loader` or
 * `/opt/Tune Loader/tune-loader` after installing the .deb.
 */
const binary = process.env['TUNE_LOADER_PACKAGED'];
test.skip(!binary, 'set TUNE_LOADER_PACKAGED to a packaged app binary');

test('the packaged app starts, shows setup, and keeps the renderer sandboxed', async () => {
  expect(existsSync(binary!)).toBe(true);
  const { page, userData, close } = await launch({ executablePath: binary });
  try {
    await expect(page.getByRole('button', { name: /Plex/ })).toBeVisible({ timeout: 30_000 });
    const info = await page.evaluate(() =>
      (globalThis as unknown as { api: { appInfo(): Promise<{ version: string }> } }).api.appInfo(),
    );
    expect(info.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(await page.evaluate(() => typeof (globalThis as { require?: unknown }).require)).toBe(
      'undefined',
    );
    const log = readFileSync(join(userData, 'logs', 'main.log'), 'utf8');
    expect(log).toContain('Tune Loader');
    expect(log).not.toMatch(/\[error\]/);
  } finally {
    await close();
  }
});
