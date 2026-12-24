#!/usr/bin/env node
/**
 * One command to get a local Plex server with the generated test library (docs/SOURCES.md).
 * Run `npm run dev:jellyfin` first: it makes the music. Safe to re-run.
 *
 * The server is not linked to any Plex account and only listens on this computer. Unlinked
 * servers answer without a token, which is enough to test everything except plex.tv sign-in.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const NAME = 'tune-loader-plex';
const BASE = 'http://127.0.0.1:32400';
const MEDIA = resolve('.dev/jellyfin/media');
const CONFIG = resolve('.dev/plex/config');
const LIBRARIES = [
  { name: 'Kids Music', path: '/media/kids-music', songs: 19 },
  { name: 'Family Music', path: '/media/family-music', songs: 4 },
];

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, method = 'GET') {
  const res = await fetch(`${BASE}${path}`, { method, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}`);
  const text = await res.text();
  return text ? JSON.parse(text).MediaContainer : null;
}

async function until(what, seconds, fn) {
  for (let i = 0; i < seconds; i++) {
    if (await fn().catch(() => false)) return;
    await sleep(1000);
  }
  throw new Error(`Timed out: ${what}`);
}

if (!existsSync(MEDIA)) throw new Error('No test music yet: run `npm run dev:jellyfin` first.');
mkdirSync(CONFIG, { recursive: true });
const exists = docker('ps', '-aq', '--filter', `name=^${NAME}$`);
if (exists) docker('start', NAME);
else
  docker(
    ...['run', '-d', '--name', NAME, '-p', '127.0.0.1:32400:32400'],
    ...['-e', `PUID=${process.getuid()}`, '-e', `PGID=${process.getgid()}`, '-e', 'VERSION=docker'],
    ...['-v', `${CONFIG}:/config`, '-v', `${MEDIA}:/media:ro`],
    'lscr.io/linuxserver/plex:latest',
  );
await until('Plex to start', 90, async () => !!(await api('/library/sections')));

const have = (await api('/library/sections')).Directory ?? [];
for (const lib of LIBRARIES) {
  if (have.some((d) => d.title === lib.name)) continue;
  const q = new URLSearchParams({
    name: lib.name,
    type: 'artist',
    agent: 'tv.plex.agents.music',
    scanner: 'Plex Music',
    language: 'en-US',
    location: lib.path,
  });
  await api(`/library/sections?${q}`, 'POST');
}
const sections = (await api('/library/sections')).Directory;
for (const s of sections) await api(`/library/sections/${s.key}/refresh`);
for (const lib of LIBRARIES) {
  const { key } = sections.find((d) => d.title === lib.name);
  await until(`${lib.name} to be scanned`, 180, async () => {
    return (await api(`/library/sections/${key}/all?type=10`)).size >= lib.songs;
  });
}
console.log(`Plex ready at ${BASE}`);
