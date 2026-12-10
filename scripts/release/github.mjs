// Minimal GitHub Releases client for release builds (docs/CI-WOODPECKER.md). Node's fetch only:
// it also runs in a bare Debian container on the Pi (Node 20).
import { openAsBlob } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

export class AlreadyPublishedError extends Error {}

/** "git+https://github.com/owner/name.git" → "owner/name". */
export function repoFromPackage(pkg) {
  const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  const m = /github\.com[/:]([^/]+\/[^/.]+)(\.git)?$/.exec(url ?? '');
  if (!m) throw new Error('package.json "repository" is not a GitHub URL');
  return m[1];
}

export function tagFor(version) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`package.json version "${version}" is not semver`);
  }
  return `v${version}`;
}

export class GitHubReleases {
  constructor({
    token,
    repo,
    fetch = globalThis.fetch,
    api = 'https://api.github.com',
    uploads = 'https://uploads.github.com',
    log = () => undefined,
  }) {
    if (!token) throw new Error('GITHUB_TOKEN is not set');
    Object.assign(this, { token, repo, fetch, api, uploads, log });
  }

  async request(method, url, { body, headers = {}, accept = 'application/vnd.github+json' } = {}) {
    const res = await this.fetch(url, {
      method,
      body,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'tune-loader-release',
        ...headers,
      },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`${method} ${url.replace(/\?.*/, '')} → ${res.status} ${text.slice(0, 200)}`);
    }
    return res;
  }

  async json(method, path, body) {
    const res = await this.request(method, `${this.api}/repos/${this.repo}${path}`, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
    });
    return res.status === 204 ? null : res.json();
  }

  /** Drafts are only listed (never fetchable by tag), so page through the list. */
  async findRelease(tag) {
    for (let page = 1; page <= 10; page++) {
      const list = await this.json('GET', `/releases?per_page=100&page=${page}`);
      const hit = list.find((r) => r.tag_name === tag);
      if (hit) return hit;
      if (list.length < 100) return null;
    }
    return null;
  }

  /** The draft for `tag`, created at `target` if missing. Refuses a published release. */
  async ensureDraft(tag, { target, name }) {
    const existing = await this.findRelease(tag);
    if (existing && !existing.draft) {
      throw new AlreadyPublishedError(`${tag} is already published: bump the version first`);
    }
    if (existing) return existing;
    this.log(`creating draft release ${tag} at ${target.slice(0, 12)}`);
    return this.json('POST', '/releases', {
      tag_name: tag,
      target_commitish: target,
      name,
      draft: true,
      generate_release_notes: true,
    });
  }

  /** Upload a file, replacing an asset of the same name. */
  async upload(release, file) {
    const name = basename(file);
    const old = (release.assets ?? []).find((a) => a.name === name);
    if (old) {
      this.log(`replacing ${name}`);
      await this.json('DELETE', `/releases/assets/${old.id}`);
    }
    const blob = await openAsBlob(file);
    this.log(`uploading ${name} (${(blob.size / 1e6).toFixed(1)} MB)`);
    const url = `${this.uploads}/repos/${this.repo}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`;
    const res = await this.request('POST', url, {
      body: blob,
      headers: { 'content-type': 'application/octet-stream' },
    });
    return res.json();
  }

  /** Download the one asset whose name matches `pattern` into `dir`. */
  async download(release, pattern, dir) {
    const matches = (release.assets ?? []).filter((a) => pattern.test(a.name));
    if (matches.length !== 1) {
      throw new Error(`expected one asset matching ${pattern}, found ${matches.length}`);
    }
    const asset = matches[0];
    const res = await this.request(
      'GET',
      `${this.api}/repos/${this.repo}/releases/assets/${asset.id}`,
      { accept: 'application/octet-stream' },
    );
    const dest = join(dir, asset.name);
    await writeFile(dest, Buffer.from(await res.arrayBuffer()));
    this.log(`downloaded ${asset.name}`);
    return dest;
  }
}
