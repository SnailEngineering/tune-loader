import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { TuneLoaderApi } from '../../src/shared/ipc';
import { launch } from './helpers';

test('first launch shows setup, IPC works, renderer is sandboxed, logs land in userData', async () => {
  const { page, userData, close } = await launch();
  try {
    await expect(page.getByRole('heading', { name: 'Set up Tune Loader' })).toBeVisible();
    expect(await page.title()).toBe('Tune Loader');

    const pong = await page.evaluate(() =>
      (globalThis as unknown as { api: TuneLoaderApi }).api.ping('hello'),
    );
    expect(pong).toBe('pong: hello');

    const leaks = await page.evaluate(() => ({
      require: typeof (globalThis as Record<string, unknown>)['require'],
      process: typeof (globalThis as Record<string, unknown>)['process'],
      api: typeof (globalThis as Record<string, unknown>)['api'],
    }));
    expect(leaks).toEqual({ require: 'undefined', process: 'undefined', api: 'object' });

    await page.evaluate(() =>
      (globalThis as unknown as { api: TuneLoaderApi }).api.log(
        'warn',
        'hello from renderer Token="shh"',
      ),
    );
    const readLog = () => {
      try {
        return readFileSync(join(userData, 'logs', 'main.log'), 'utf8');
      } catch {
        return '';
      }
    };
    await expect.poll(readLog).toMatch(/\(renderer\).*hello from renderer Token="\[redacted\]"/);
    expect(readLog()).toMatch(/Tune Loader .* starting/);
    expect(readLog()).not.toContain('shh');
  } finally {
    await close();
  }
});

test('a bad server address shows a grown-up friendly error', async () => {
  const { page, close } = await launch();
  try {
    await page.getByLabel('Jellyfin address').fill('http://127.0.0.1:65530');
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByRole('alert')).toContainText("Can't reach that server");
  } finally {
    await close();
  }
});
