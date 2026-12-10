// Usage: node scripts/release/download.mjs <asset-regex> <dir>
// Fetches one installer from the draft release for package.json's version (the Pi smoke job).
import { mkdirSync } from 'node:fs';
import { client, run, tag } from './cli.mjs';

run(async () => {
  const [pattern, dir] = process.argv.slice(2);
  if (!pattern || !dir) throw new Error('usage: download.mjs <asset-regex> <dir>');
  const gh = client();
  const release = await gh.findRelease(tag);
  if (!release) throw new Error(`no release ${tag}`);
  mkdirSync(dir, { recursive: true });
  console.log(await gh.download(release, new RegExp(pattern), dir));
});
