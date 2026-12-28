import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch } from './helpers';

let server: Server;
let url = '';
test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    const asset = (name: string) => ({
      name,
      browser_download_url: `https://github.com/o/r/releases/download/v9.9.9/${name}`,
    });
    res.end(
      JSON.stringify({
        tag_name: 'v9.9.9',
        html_url: 'https://github.com/o/r/releases/tag/v9.9.9',
        assets: [
          asset('tune-loader-9.9.9-mac-universal.dmg'),
          asset('tune-loader_9.9.9_arm64.deb'),
          asset('tune-loader_9.9.9_amd64.deb'),
          asset('tune-loader-9.9.9-win-x64.exe'),
        ],
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/latest`;
});
test.afterAll(() => server.close());

test('Grown-ups shows a newer release with the right download', async () => {
  test.setTimeout(90_000);
  const { page, close } = await launch({
    env: { TUNE_LOADER_UPDATE_CHECK: '1', TUNE_LOADER_TEST_RELEASES_URL: url },
  });
  try {
    // The first run is all for grown-ups; from then on the kids' screens have a quiet dot.
    await page.getByRole('button', { name: /Folder/ }).click();
    await page.getByLabel('Folder', { exact: true }).fill(resolve('test/fixtures/music'));
    await page.getByRole('button', { name: 'Use this folder' }).click();
    await page.getByLabel("Kid's name").fill('Ava');
    await page.getByRole('button', { name: 'Add kid' }).click();
    const dot = page.getByRole('img', { name: 'update ready' });
    await expect(dot).toBeVisible();
    await expect(page.getByText(/9\.9\.9/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Grown-ups' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Tune Loader 9.9.9 is out' }),
    ).toBeVisible();
    const file = {
      darwin: 'tune-loader-9.9.9-mac-universal.dmg',
      linux:
        process.arch === 'arm64' ? 'tune-loader_9.9.9_arm64.deb' : 'tune-loader_9.9.9_amd64.deb',
      win32: 'tune-loader-9.9.9-win-x64.exe',
    }[process.platform as 'darwin' | 'linux' | 'win32'];
    // Not clicked: that would open the real browser.
    await expect(page.getByRole('button', { name: `Download ${file}` })).toBeVisible();
    const banner = (await page.locator('.banner').boundingBox())!;
    const below = (await page.getByRole('button', { name: 'Add a kid' }).boundingBox())!;
    expect(below.y - (banner.y + banner.height)).toBeGreaterThanOrEqual(8);
    // A grown-up knows now.
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: 'Grown-ups' })).toBeVisible();
    await expect(dot).toHaveCount(0);
  } finally {
    await close();
  }
});
