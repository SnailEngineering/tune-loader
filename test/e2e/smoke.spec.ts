import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

test('app launches, IPC works, renderer is sandboxed, logs land in userData', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'tune-loader-e2e-'));
  const app = await electron.launch({
    args: ['.'],
    env: { ...process.env, ELECTRON_RENDERER_URL: '', TUNE_LOADER_USER_DATA: userData },
  });
  try {
    const page = await app.firstWindow();

    await expect(page.getByRole('heading', { name: 'Hello from Tune Loader' })).toBeVisible();
    await expect(page.getByTestId('pong')).toHaveText('pong: hello');
    expect(await page.title()).toBe('Tune Loader');

    const leaks = await page.evaluate(() => ({
      require: typeof (globalThis as Record<string, unknown>)['require'],
      process: typeof (globalThis as Record<string, unknown>)['process'],
      api: typeof (globalThis as Record<string, unknown>)['api'],
    }));
    expect(leaks).toEqual({ require: 'undefined', process: 'undefined', api: 'object' });

    await page.evaluate(() =>
      (globalThis as unknown as { api: import('../../src/shared/ipc').TuneLoaderApi }).api.log(
        'warn',
        'hello from renderer Token="shh"',
      ),
    );
    await expect
      .poll(() => {
        try {
          return readFileSync(join(userData, 'logs', 'main.log'), 'utf8');
        } catch {
          return '';
        }
      })
      .toMatch(/\(renderer\).*hello from renderer Token="\[redacted\]"/);
    const logText = readFileSync(join(userData, 'logs', 'main.log'), 'utf8');
    expect(logText).toMatch(/Tune Loader .* starting/);
    expect(logText).not.toContain('shh');
  } finally {
    await app.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
