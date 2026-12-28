import { describe, expect, it, vi } from 'vitest';
import { assetPattern, checkForUpdate, isNewer, RELEASES_API, UpdateWatcher } from './updates';

const ASSETS = [
  'tune-loader-0.2.0-mac-universal.dmg',
  'tune-loader-0.2.0-win-x64.exe',
  'tune-loader_0.2.0_arm64.deb',
  'tune-loader_0.2.0_amd64.deb',
  'tune-loader-0.2.0-linux-x86_64.AppImage',
  'tune-loader-0.2.0-linux-arm64.AppImage',
].map((name) => ({
  name,
  browser_download_url: `https://github.com/o/r/releases/download/v0.2.0/${name}`,
}));

const release = (over: object = {}) =>
  new Response(
    JSON.stringify({
      tag_name: 'v0.2.0',
      html_url: 'https://github.com/o/r/releases/tag/v0.2.0',
      assets: ASSETS,
      ...over,
    }),
  );

describe('isNewer', () => {
  it.each([
    ['0.2.0', '0.1.9', true],
    ['v1.0.0', '0.9.9', true],
    ['0.1.0', '0.1.0', false],
    ['0.1.0', '0.2.0', false],
    ['0.10.0', '0.9.0', true],
    ['1.0.0', '1.0.0-beta.2', true],
    ['1.0.0-beta.2', '1.0.0', false],
    ['1.0.0-beta.2', '1.0.0-beta.1', true],
  ])('%s newer than %s: %s', (a, b, want) => {
    expect(isNewer(a, b)).toBe(want);
  });
});

describe('assetPattern', () => {
  const pick = (platform: string, arch: string, appImage = false) => {
    const p = assetPattern(platform, arch, appImage);
    return ASSETS.filter((a) => p?.test(a.name)).map((a) => a.name);
  };
  it('picks exactly one installer per computer', () => {
    expect(pick('darwin', 'arm64')).toEqual(['tune-loader-0.2.0-mac-universal.dmg']);
    expect(pick('win32', 'x64')).toEqual(['tune-loader-0.2.0-win-x64.exe']);
    expect(pick('linux', 'arm64')).toEqual(['tune-loader_0.2.0_arm64.deb']);
    expect(pick('linux', 'arm')).toEqual([]);
    expect(pick('linux', 'x64')).toEqual(['tune-loader_0.2.0_amd64.deb']);
    expect(pick('linux', 'x64', true)).toEqual(['tune-loader-0.2.0-linux-x86_64.AppImage']);
    expect(pick('linux', 'arm64', true)).toEqual(['tune-loader-0.2.0-linux-arm64.AppImage']);
    expect(assetPattern('freebsd', 'x64', false)).toBeNull();
  });
});

describe('checkForUpdate', () => {
  const opts = { current: '0.1.0', platform: 'linux', arch: 'arm64', appImage: false };

  it("reports a newer release with this computer's download", async () => {
    const fetch = vi.fn(async () => release());
    const got = await checkForUpdate({ ...opts, fetch });
    expect(fetch).toHaveBeenCalledWith(RELEASES_API, expect.anything());
    expect(got).toEqual({
      version: '0.2.0',
      pageUrl: 'https://github.com/o/r/releases/tag/v0.2.0',
      downloadUrl: expect.stringMatching(/_arm64\.deb$/),
      fileName: 'tune-loader_0.2.0_arm64.deb',
    });
  });

  it('ignores the same version, drafts and pre-releases', async () => {
    for (const over of [{ tag_name: 'v0.1.0' }, { draft: true }, { prerelease: true }]) {
      expect(await checkForUpdate({ ...opts, fetch: async () => release(over) })).toBeNull();
    }
  });

  it('treats "nothing published yet" as no update, other errors as failures', async () => {
    expect(
      await checkForUpdate({ ...opts, fetch: async () => new Response('', { status: 404 }) }),
    ).toBeNull();
    await expect(
      checkForUpdate({ ...opts, fetch: async () => new Response('', { status: 403 }) }),
    ).rejects.toThrow(/403/);
  });

  it('still links the release page when there is no matching installer', async () => {
    const got = await checkForUpdate({ ...opts, fetch: async () => release({ assets: [] }) });
    expect(got).toMatchObject({ downloadUrl: null, fileName: null });
  });
});

describe('UpdateWatcher', () => {
  it('remembers the result, logs failures, and opens only github.com', async () => {
    const opened: string[] = [];
    const logs: string[] = [];
    const found: string[] = [];
    let next: () => Promise<unknown> = async () => ({
      version: '0.2.0',
      pageUrl: 'https://github.com/o/r/releases/tag/v0.2.0',
      downloadUrl: null,
      fileName: null,
    });
    const w = new UpdateWatcher(
      () => next() as never,
      (l, m) => logs.push(`${l} ${m}`),
      async (u) => void opened.push(u),
      (u) => found.push(u.version),
    );
    await w.refresh();
    expect(found).toEqual(['0.2.0']);
    expect(w.status()?.version).toBe('0.2.0');
    await w.open();
    expect(opened).toEqual(['https://github.com/o/r/releases/tag/v0.2.0']);

    next = async () => {
      throw new Error('offline');
    };
    await w.refresh();
    expect(w.status()?.version).toBe('0.2.0'); // keeps the last good answer
    expect(logs.at(-1)).toBe('warn update check failed: offline');

    next = async () => ({ version: '9', pageUrl: 'https://evil.example/x', downloadUrl: null });
    await w.refresh();
    await expect(w.open()).rejects.toThrow(/refusing/);
    expect(opened).toHaveLength(1);
  });
});
