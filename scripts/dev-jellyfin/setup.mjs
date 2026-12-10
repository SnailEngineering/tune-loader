#!/usr/bin/env node
/**
 * One command to get a browsable Jellyfin 12.4 dev server at http://localhost:8096
 * (PLAN Phase 1 "Docker Jellyfin dev fixture"). Idempotent: safe to re-run.
 *
 *   node scripts/dev-jellyfin/setup.mjs [--image jellyfin/jellyfin:12.4] [--port 8096] [--bulk N] [--reset]
 *
 * Creates:
 *   - libraries "Kids Music" (/media/kids-music) and "Family Music" (/media/family-music)
 *   - admin user  `admin` / `dev-admin-pass`
 *   - kid users   `kid-a` (Kids Music only), `kid-b` (both libraries), passwords `dev-kid-pass`
 *   - a playlist "Car Songs" owned by kid-b
 * and writes `.dev/jellyfin/credentials.json`. DEV ONLY: these passwords are not secrets.
 */
import { execFileSync } from 'node:child_process';

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const IMAGE = opt('image', 'jellyfin/jellyfin:12.4');
const PORT = Number(opt('port', '8096'));
const BULK = Number(opt('bulk', '0'));
const CONTAINER = opt('name', 'tune-loader-jellyfin');
const ROOT = resolve('.dev/jellyfin');
const BASE = `http://localhost:${PORT}`;

const ADMIN = { name: 'admin', password: 'dev-admin-pass' };
const KIDS = [
  { name: 'kid-a', password: 'dev-kid-pass', libraries: ['Kids Music'] },
  { name: 'kid-b', password: 'dev-kid-pass', libraries: ['Kids Music', 'Family Music'] },
];
const LIBRARIES = [
  { name: 'Kids Music', path: '/media/kids-music' },
  { name: 'Family Music', path: '/media/family-music' },
];

const deviceId = `tune-loader-dev-setup`;
const authHeader = (token) =>
  `MediaBrowser Client="Tune Loader Dev Setup", Device="dev", DeviceId="${deviceId}", Version="0.0.1"${token ? `, Token="${token}"` : ''}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, { token, body, query } = {}) {
  const url = new URL(path, BASE);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, String(v));
  // A fresh server answers 503 ("still starting") or drops connections for a while after it
  // first responds. Retry both for up to two minutes.
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: authHeader(token),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      if (attempt >= 60) throw err;
      await sleep(2000);
      continue;
    }
    if (res.status !== 503 || attempt >= 60) break;
    await res.body?.cancel();
    await sleep(2000);
  }
  if (!res.ok) {
    const text = (await res.text()).slice(0, 300);
    throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function sh(cmd, argv, opts = {}) {
  return execFileSync(cmd, argv, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  }).trim();
}

function ensureContainer() {
  if (args.includes('--reset')) {
    try {
      sh('docker', ['rm', '-f', CONTAINER]);
    } catch {
      /* not running */
    }
    rmSync(join(ROOT, 'config'), { recursive: true, force: true });
    rmSync(join(ROOT, 'cache'), { recursive: true, force: true });
  }
  for (const d of ['config', 'cache', 'media']) mkdirSync(join(ROOT, d), { recursive: true });

  execFileSync(
    'node',
    [
      join(import.meta.dirname, 'generate-library.mjs'),
      join(ROOT, 'media'),
      ...(BULK ? ['--bulk', String(BULK)] : []),
    ],
    {
      stdio: 'inherit',
    },
  );

  const running = sh('docker', [
    'ps',
    '-a',
    '--filter',
    `name=^${CONTAINER}$`,
    '--format',
    '{{.State}}',
  ]);
  if (running === 'running') return;
  if (running) {
    sh('docker', ['start', CONTAINER]);
    return;
  }
  sh('docker', [
    'run',
    '-d',
    '--name',
    CONTAINER,
    '-p',
    `${PORT}:8096`,
    '-v',
    `${join(ROOT, 'config')}:/config`,
    '-v',
    `${join(ROOT, 'cache')}:/cache`,
    '-v',
    `${join(ROOT, 'media')}:/media:ro`,
    IMAGE,
  ]);
}

async function waitForServer() {
  for (let i = 0; i < 90; i++) {
    try {
      // While starting, the server can answer without its real info: wait for the version.
      const info = await api('GET', '/System/Info/Public');
      if (info?.Version) return info;
    } catch {
      /* not up yet */
    }
    await sleep(2000);
  }
  throw new Error('Jellyfin did not come up');
}

async function main() {
  ensureContainer();
  let info = await waitForServer();
  console.log(`Jellyfin ${info.Version} up at ${BASE}`);

  if (!info.StartupWizardCompleted) {
    // 12.4 still needs the (deprecated) GET first: it creates the initial user that POST renames.
    await api('GET', '/Startup/User');
    await api('POST', '/Startup/User', { body: { Name: ADMIN.name, Password: ADMIN.password } });
    await api('POST', '/Startup/Complete');
    info = await waitForServer();
    console.log('Startup wizard completed.');
  }

  const auth = await api('POST', '/Users/AuthenticateByName', {
    body: { Username: ADMIN.name, Pw: ADMIN.password },
  });
  const adminToken = auth.AccessToken;

  // Make sure Quick Connect is available (PLAN Q2 wizard flow).
  const config = await api('GET', '/System/Configuration', { token: adminToken });
  if (!config.QuickConnectAvailable) {
    await api('POST', '/System/Configuration', {
      token: adminToken,
      body: { ...config, QuickConnectAvailable: true },
    });
  }

  let folders = await api('GET', '/Library/VirtualFolders', { token: adminToken });
  for (const lib of LIBRARIES) {
    if (folders.some((f) => f.Name === lib.name)) continue;
    await api('POST', '/Library/VirtualFolders', {
      token: adminToken,
      query: { name: lib.name, collectionType: 'music', refreshLibrary: 'false' },
      body: { LibraryOptions: { PathInfos: [{ Path: lib.path }], EnableRealtimeMonitor: false } },
    });
    console.log(`Added library ${lib.name}`);
  }
  folders = await api('GET', '/Library/VirtualFolders', { token: adminToken });
  const folderId = Object.fromEntries(folders.map((f) => [f.Name, f.ItemId]));

  const scanStart = Date.now();
  await api('POST', '/Library/Refresh', { token: adminToken });
  console.log('Scanning libraries...');
  // Settled = the scan task has finished since we started it, every song has been probed (all
  // fixture songs have track numbers), and the song count held for two polls. A fresh server
  // (CI) lists albums long before their songs are read.
  let albums = 0;
  let songs = -1;
  let stableFor = 0;
  for (let i = 0; i < 150 && stableFor < 2; i++) {
    await sleep(2000);
    const tasks = await api('GET', '/ScheduledTasks', {
      token: adminToken,
      query: { isHidden: 'false' },
    });
    const scan = tasks.find((t) => t.Key === 'RefreshLibrary');
    const ended = Date.parse(scan?.LastExecutionResult?.EndTimeUtc ?? '') || 0;
    const scanDone = !scan || (scan.State === 'Idle' && ended >= scanStart - 1000);
    const audio = await api('GET', '/Items', {
      token: adminToken,
      query: { recursive: 'true', includeItemTypes: 'Audio' },
    });
    const unprobed = audio.Items.filter((t) => t.IndexNumber == null).length;
    albums = (
      await api('GET', '/Items', {
        token: adminToken,
        query: { recursive: 'true', includeItemTypes: 'MusicAlbum', limit: '0' },
      })
    ).TotalRecordCount;
    const settledNow = scanDone && unprobed === 0 && audio.TotalRecordCount > 0;
    stableFor = settledNow && audio.TotalRecordCount === songs ? stableFor + 1 : 0;
    songs = audio.TotalRecordCount;
    if (i % 5 === 4 && stableFor === 0) {
      console.log(
        `  …scan ${scan?.State ?? '?'}, ${songs} songs (${unprobed} unread), ${albums} albums`,
      );
    }
  }
  if (stableFor < 2) throw new Error('library scan did not settle in 5 minutes');
  console.log(`Scan settled: ${albums} albums, ${songs} songs.`);

  const users = await api('GET', '/Users', { token: adminToken });
  const creds = { server: BASE, serverId: info.Id, version: info.Version, admin: ADMIN, kids: [] };
  for (const kid of KIDS) {
    let user = users.find((u) => u.Name === kid.name);
    if (!user) {
      user = await api('POST', '/Users/New', {
        token: adminToken,
        body: { Name: kid.name, Password: kid.password },
      });
      console.log(`Created user ${kid.name}`);
    }
    const policy = {
      ...user.Policy,
      IsAdministrator: false,
      EnableAllFolders: false,
      EnabledFolders: kid.libraries.map((n) => folderId[n]),
      EnableContentDownloading: true,
      EnableAudioPlaybackTranscoding: true,
      EnableMediaPlayback: true,
      EnableContentDeletion: false,
      EnableRemoteAccess: false,
      EnableLiveTvAccess: false,
    };
    await api('POST', `/Users/${user.Id}/Policy`, { token: adminToken, body: policy });
    creds.kids.push({
      name: kid.name,
      password: kid.password,
      userId: user.Id,
      libraries: kid.libraries,
    });
  }

  // A playlist for kid-b, created with kid-b's own token (checks kids may create playlists, PLAN Q16).
  const kidB = creds.kids.find((k) => k.name === 'kid-b');
  const kidBAuth = await api('POST', '/Users/AuthenticateByName', {
    body: { Username: kidB.name, Pw: kidB.password },
  });
  const existing = await api('GET', '/Items', {
    token: kidBAuth.AccessToken,
    query: { userId: kidB.userId, recursive: 'true', includeItemTypes: 'Playlist' },
  });
  if (!existing.Items.some((p) => p.Name === 'Car Songs')) {
    const songs = await api('GET', '/Items', {
      token: kidBAuth.AccessToken,
      query: {
        userId: kidB.userId,
        recursive: 'true',
        includeItemTypes: 'Audio',
        sortBy: 'SortName',
        limit: '4',
      },
    });
    await api('POST', '/Playlists', {
      token: kidBAuth.AccessToken,
      body: {
        Name: 'Car Songs',
        UserId: kidB.userId,
        MediaType: 'Audio',
        Ids: songs.Items.map((s) => s.Id),
      },
    });
    console.log('Created playlist "Car Songs" for kid-b');
  }

  writeFileSync(join(ROOT, 'credentials.json'), `${JSON.stringify(creds, null, 2)}\n`);
  console.log(`Done. Credentials (dev only) in ${join(ROOT, 'credentials.json')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
