// Shared bits for the release command-line scripts.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { GitHubReleases, repoFromPackage, tagFor } from './github.mjs';

export const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url)));
export const tag = tagFor(pkg.version);

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/** CI passes the token as a secret; on a dev machine fall back to the gh CLI's login. */
function token() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

export function client() {
  return new GitHubReleases({
    token: token(),
    repo: process.env.GITHUB_REPOSITORY || repoFromPackage(pkg),
    log: (m) => console.log(m),
  });
}

export function headCommit() {
  return process.env.CI_COMMIT_SHA || git('rev-parse', 'HEAD');
}

export function run(main) {
  main().catch((err) => {
    console.error(`✗ ${err.message}`);
    process.exit(1);
  });
}
