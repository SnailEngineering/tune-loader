import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AlreadyPublishedError, GitHubReleases, repoFromPackage, tagFor } from './github.mjs';

/** In-memory GitHub: just enough of the Releases API. */
function fakeGitHub(releases = []) {
  const calls = [];
  let nextId = 100;
  const json = (body, status = 200) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status });
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    calls.push(`${method} ${u.host}${u.pathname}`);
    if (init.headers.authorization !== 'Bearer t0k') return json({}, 401);
    let m;
    if (method === 'GET' && u.pathname === '/repos/o/r/releases') {
      const page = Number(u.searchParams.get('page'));
      return json(page === 1 ? releases : []);
    }
    if (method === 'POST' && u.pathname === '/repos/o/r/releases') {
      const body = JSON.parse(init.body);
      const rel = { id: nextId++, ...body, assets: [], html_url: 'https://x/rel' };
      releases.push(rel);
      return json(rel, 201);
    }
    if ((m = /^\/repos\/o\/r\/releases\/assets\/(\d+)$/.exec(u.pathname))) {
      const id = Number(m[1]);
      const rel = releases.find((r) => r.assets.some((a) => a.id === id));
      if (method === 'DELETE') {
        rel.assets = rel.assets.filter((a) => a.id !== id);
        return json(null, 204);
      }
      expect(init.headers.accept).toBe('application/octet-stream');
      return new Response(rel.assets.find((a) => a.id === id).data);
    }
    if (method === 'POST' && (m = /^\/repos\/o\/r\/releases\/(\d+)\/assets$/.exec(u.pathname))) {
      expect(u.host).toBe('uploads.github.com');
      const rel = releases.find((r) => r.id === Number(m[1]));
      const asset = {
        id: nextId++,
        name: u.searchParams.get('name'),
        data: Buffer.from(await init.body.arrayBuffer()).toString(),
      };
      rel.assets.push(asset);
      return json(asset, 201);
    }
    return json({ message: 'not faked' }, 404);
  };
  return { fetch, calls, releases };
}

describe('release helpers', () => {
  it('reads the repo from package.json', () => {
    expect(repoFromPackage({ repository: { url: 'git+https://github.com/o/r.git' } })).toBe('o/r');
    expect(() => repoFromPackage({})).toThrow(/not a GitHub URL/);
  });
  it('makes tags from semver only', () => {
    expect(tagFor('0.1.0')).toBe('v0.1.0');
    expect(tagFor('1.2.3-beta.1')).toBe('v1.2.3-beta.1');
    expect(() => tagFor('1.2')).toThrow(/not semver/);
  });
  it('needs a token', () => {
    expect(() => new GitHubReleases({ token: '', repo: 'o/r' })).toThrow(/GITHUB_TOKEN/);
  });
});

describe('GitHubReleases', () => {
  let dir;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'release-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const make = (fake) => new GitHubReleases({ token: 't0k', repo: 'o/r', fetch: fake.fetch });

  it('creates a draft at the commit, then reuses it', async () => {
    const fake = fakeGitHub();
    const gh = make(fake);
    const a = await gh.ensureDraft('v0.1.0', { target: 'abc123', name: 'Tune Loader 0.1.0' });
    expect(a).toMatchObject({ tag_name: 'v0.1.0', target_commitish: 'abc123', draft: true });
    const b = await gh.ensureDraft('v0.1.0', { target: 'zzz', name: 'x' });
    expect(b.id).toBe(a.id);
    expect(fake.releases).toHaveLength(1);
  });

  it('refuses to touch a published release', async () => {
    const gh = make(fakeGitHub([{ id: 1, tag_name: 'v0.1.0', draft: false, assets: [] }]));
    await expect(gh.ensureDraft('v0.1.0', { target: 'a', name: 'x' })).rejects.toBeInstanceOf(
      AlreadyPublishedError,
    );
  });

  it('uploads, replaces a same-named asset, and downloads by pattern', async () => {
    const fake = fakeGitHub();
    const gh = make(fake);
    const rel = await gh.ensureDraft('v0.1.0', { target: 'abc', name: 'x' });
    const deb = join(dir, 'tune-loader_0.1.0_arm64.deb');
    await writeFile(deb, 'first');
    await gh.upload(rel, deb);
    await writeFile(deb, 'second');
    await gh.upload(await gh.findRelease('v0.1.0'), deb);
    const fresh = await gh.findRelease('v0.1.0');
    expect(fresh.assets.map((a) => a.name)).toEqual(['tune-loader_0.1.0_arm64.deb']);

    const out = join(dir, 'out');
    await import('node:fs/promises').then((fs) => fs.mkdir(out));
    const got = await gh.download(fresh, /_arm64\.deb$/, out);
    expect(await readFile(got, 'utf8')).toBe('second');
    await expect(gh.download(fresh, /\.exe$/, out)).rejects.toThrow(/found 0/);
  });

  it('reports HTTP errors with the status', async () => {
    const gh = new GitHubReleases({ token: 'wrong', repo: 'o/r', fetch: fakeGitHub().fetch });
    await expect(gh.findRelease('v1.0.0')).rejects.toThrow(/401/);
  });
});
