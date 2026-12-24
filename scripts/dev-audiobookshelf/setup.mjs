#!/usr/bin/env node
/**
 * One command to get a local Audiobookshelf with a few generated books (docs/SOURCES.md).
 * Safe to re-run. Only listens on this computer. DEV ONLY: these passwords are not secrets.
 *
 *   - libraries "Kids Books" and "Family Books"
 *   - admin user `root` / `dev-admin-pass`; `kid-a` (Kids Books only) / `dev-kid-pass`
 * and writes `.dev/audiobookshelf/credentials.json`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const NAME = 'tune-loader-audiobookshelf';
const IMAGE = 'ghcr.io/advplyr/audiobookshelf:latest';
const BASE = 'http://127.0.0.1:13378';
const ROOT = resolve('.dev/audiobookshelf');
const BOOKS = join(ROOT, 'books');
const ADMIN = { username: 'root', password: 'dev-admin-pass' };
const KID = { username: 'kid-a', password: 'dev-kid-pass' };

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const ffmpeg = (...args) =>
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tone = (hz, s) => [
  '-f',
  'lavfi',
  '-i',
  `sine=frequency=${hz}:sample_rate=44100:duration=${s}`,
];
const tags = (t) => Object.entries(t).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);

function cover(dir, color) {
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=600x900`,
    '-frames:v',
    '1',
    join(dir, 'cover.jpg'),
  );
}

/** One .m4b with three chapters, a book of MP3 files, and one long file without chapters. */
function makeBooks() {
  const moon = join(BOOKS, 'kids/Ada Finch/The Moon Garden');
  mkdirSync(moon, { recursive: true });
  const chapters = [
    ['The Gate', 0, 6000],
    ['Night Flowers', 6000, 14000],
    ['Home Again', 14000, 20000],
  ];
  const meta = join(ROOT, 'chapters.txt');
  writeFileSync(
    meta,
    [
      ';FFMETADATA1',
      ...['title=The Moon Garden', 'artist=Ada Finch', 'album=The Moon Garden', 'date=2020'],
      ...chapters.flatMap(([title, start, end]) => [
        ...['[CHAPTER]', 'TIMEBASE=1/1000', `START=${start}`, `END=${end}`, `title=${title}`],
      ]),
    ].join('\n'),
  );
  ffmpeg(
    ...tone(440, 20),
    ...['-i', meta, '-map', '0:a', '-map_metadata', '1', '-c:a', 'aac', '-b:a', '64k', '-f', 'mp4'],
    join(moon, 'The Moon Garden.m4b'),
  );
  cover(moon, 'navy');

  const bear = join(BOOKS, 'kids/Tom Reed/Bear Builds a Boat');
  mkdirSync(bear, { recursive: true });
  ['Wood', 'Rope', 'Water'].forEach((title, i) => {
    const t = { title, artist: 'Tom Reed', album: 'Bear Builds a Boat', track: `${i + 1}/3` };
    const out = join(bear, `0${i + 1} ${title}.mp3`);
    ffmpeg(...tone(300 + i * 100, 5), '-c:a', 'libmp3lame', '-b:a', '64k', ...tags(t), out);
  });
  cover(bear, 'brown');

  const late = join(BOOKS, 'family/Una Black/Midnight Case');
  mkdirSync(late, { recursive: true });
  ffmpeg(...tone(200, 8), '-c:a', 'libmp3lame', '-b:a', '64k', join(late, 'Midnight Case.mp3'));
}

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 200)}`);
  return text.startsWith('{') ? JSON.parse(text) : text;
}

async function until(what, seconds, fn) {
  for (let i = 0; i < seconds; i++) {
    const found = await fn().catch(() => null);
    if (found) return found;
    await sleep(1000);
  }
  throw new Error(`Timed out: ${what}`);
}

if (!existsSync(BOOKS)) makeBooks();
for (const d of ['config', 'metadata']) mkdirSync(join(ROOT, d), { recursive: true });
if (docker('ps', '-aq', '--filter', `name=^${NAME}$`)) docker('start', NAME);
else
  docker(
    ...['run', '-d', '--name', NAME, '-p', '127.0.0.1:13378:80'],
    ...['-v', `${ROOT}/config:/config`, '-v', `${ROOT}/metadata:/metadata`],
    ...['-v', `${BOOKS}:/books:ro`, IMAGE],
  );
const status = await until('Audiobookshelf to start', 60, () => api('/status'));
if (!status.isInit) await api('/init', { method: 'POST', body: { newRoot: ADMIN } });

const { user } = await api('/login', { method: 'POST', body: ADMIN });
const token = user.accessToken ?? user.token;
const libraries = {};
for (const [name, dir, count] of [
  ['Kids Books', 'kids', 2],
  ['Family Books', 'family', 1],
]) {
  const have = (await api('/api/libraries', { token })).libraries.find((l) => l.name === name);
  const lib =
    have ??
    (await api('/api/libraries', {
      method: 'POST',
      token,
      body: { name, mediaType: 'book', folders: [{ fullPath: `/books/${dir}` }] },
    }));
  libraries[name] = lib.id;
  if (!have) await api(`/api/libraries/${lib.id}/scan`, { method: 'POST', token });
  await until(`${name} to be scanned`, 60, async () => {
    const page = await api(`/api/libraries/${lib.id}/items?limit=0`, { token });
    return page.total >= count;
  });
}
const { users } = await api('/api/users', { token });
if (!users.some((u) => u.username === KID.username))
  await api('/api/users', {
    method: 'POST',
    token,
    body: {
      ...KID,
      type: 'user',
      isActive: true,
      permissions: { accessAllLibraries: false, download: true },
      librariesAccessible: [libraries['Kids Books']],
    },
  });
writeFileSync(
  join(ROOT, 'credentials.json'),
  JSON.stringify({ server: BASE, version: status.serverVersion, admin: ADMIN, kid: KID }, null, 2),
);
console.log(`Audiobookshelf ${status.serverVersion} ready at ${BASE}`);
