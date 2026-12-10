import { _electron as electron, expect, test } from '@playwright/test';

test('app launches, IPC works, renderer is sandboxed', async () => {
  const app = await electron.launch({
    args: ['.'],
    env: { ...process.env, ELECTRON_RENDERER_URL: '' },
  });
  const page = await app.firstWindow();

  await expect(page.getByRole('heading', { name: 'Hello from Tune Loader' })).toBeVisible();
  await expect(page.getByTestId('pong')).toHaveText('pong: hello');

  const leaks = await page.evaluate(() => ({
    require: typeof (globalThis as Record<string, unknown>)['require'],
    process: typeof (globalThis as Record<string, unknown>)['process'],
    api: typeof (globalThis as Record<string, unknown>)['api'],
  }));
  expect(leaks).toEqual({ require: 'undefined', process: 'undefined', api: 'object' });

  const title = await page.title();
  expect(title).toBe('Tune Loader');
  await app.close();
});
