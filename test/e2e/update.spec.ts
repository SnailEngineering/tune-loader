import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { devCreds, launch, setUpKids } from './helpers';

const creds = await devCreds();
test.skip(!creds, 'needs `npm run dev:jellyfin`');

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
    await setUpKids(page, creds!);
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
  } finally {
    await close();
  }
});
