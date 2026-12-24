#!/usr/bin/env node
/**
 * Download the ffmpeg programs that go inside the installers (docs/SOURCES.md):
 *   node scripts/fetch-ffmpeg.mjs mac | win
 * Linux packages use the system's ffmpeg instead. Builds come from the ffmpeg-static project;
 * every download must match the SHA-256 pinned here. Safe to re-run.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

const RELEASE = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1';
const BUILDS = {
  mac: [
    {
      arch: 'arm64',
      asset: 'darwin-arm64',
      sha256: 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584',
    },
    {
      arch: 'x64',
      asset: 'darwin-x64',
      sha256: 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894',
    },
  ],
  win: [
    {
      arch: 'x64',
      asset: 'win32-x64',
      sha256: '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00',
    },
  ],
};

const os = process.argv[2];
const builds = BUILDS[os];
if (!builds) {
  console.error('usage: fetch-ffmpeg.mjs mac|win');
  process.exit(1);
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function get(name) {
  const res = await fetch(`${RELEASE}/${name}`, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const licences = await Promise.all(
  builds.map(async (b) => `--- ${b.asset} ---\n\n${await get(`${b.asset}.LICENSE`)}`),
);
const notice = [
  'Tune Loader runs this separate ffmpeg program to convert songs to MP3.',
  'ffmpeg is free software under the GNU General Public License; its licence follows.',
  `This unmodified build, and links to its source code: ${RELEASE.replace('/download/', '/tag/')}`,
  'ffmpeg source code: https://ffmpeg.org/download.html',
  '',
  ...licences,
].join('\n');

await Promise.all(
  builds.map(async (b) => {
    const dir = resolve('.cache/ffmpeg', `${os}-${b.arch}`);
    const file = join(dir, os === 'win' ? 'ffmpeg.exe' : 'ffmpeg');
    mkdirSync(dir, { recursive: true });
    if (!existsSync(file) || sha256(readFileSync(file)) !== b.sha256) {
      const program = gunzipSync(await get(`ffmpeg-${b.asset}.gz`));
      if (sha256(program) !== b.sha256) throw new Error(`${b.asset}: checksum mismatch`);
      writeFileSync(file, program, { mode: 0o755 });
    }
    // The same text for every arch: the universal Mac build needs identical files.
    writeFileSync(join(dir, 'LICENSE.txt'), notice);
    console.log(`ffmpeg ready: ${file}`);
  }),
);
