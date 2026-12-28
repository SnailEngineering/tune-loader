/**
 * "New version available" check (PLAN Q18, docs/CI-WOODPECKER.md). Reads the latest *published*
 * GitHub release (drafts are never returned) with no token and sends nothing about the user.
 * Unsigned Mac and .deb installs can't update themselves, so the app only shows a link.
 */
import type { UpdateView } from '@shared/ipc';
import type { FetchLike } from '../net/fetch';

export const RELEASES_API =
  'https://api.github.com/repos/SnailEngineering/tune-loader/releases/latest';

interface Release {
  tag_name: string;
  html_url: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: { name: string; browser_download_url: string }[];
}

/** Numeric x.y.z compare; a pre-release (1.2.0-beta) sorts before its release. */
export function isNewer(candidate: string, current: string): boolean {
  const parse = (v: string) => {
    const [core = '', pre] = v.replace(/^v/, '').split('-', 2);
    return { nums: core.split('.').map((n) => Number(n) || 0), pre: pre ?? null };
  };
  const a = parse(candidate);
  const b = parse(current);
  for (let i = 0; i < 3; i++) {
    const d = (a.nums[i] ?? 0) - (b.nums[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  if (a.pre === b.pre) return false;
  if (a.pre === null) return true; // 1.2.0 > 1.2.0-beta
  if (b.pre === null) return false;
  return a.pre > b.pre;
}

/** The installer for this computer, matching electron-builder.yml's artifact names. */
export function assetPattern(platform: string, arch: string, appImage: boolean): RegExp | null {
  if (platform === 'darwin') return /-mac-universal\.dmg$/;
  if (platform === 'win32') return new RegExp(`-win-${arch}\\.exe$`);
  if (platform === 'linux') {
    if (appImage) return arch === 'x64' ? /-linux-x86_64\.AppImage$/ : /-linux-arm64\.AppImage$/;
    const deb = { x64: 'amd64', arm64: 'arm64' }[arch]; // no 32-bit ARM build (Electron 45)
    return deb ? new RegExp(`_${deb}\\.deb$`) : null;
  }
  return null;
}

export async function checkForUpdate(opts: {
  fetch: FetchLike;
  current: string;
  platform: string;
  arch: string;
  appImage: boolean;
  /** Tests point this at a fake GitHub. */
  url?: string;
}): Promise<UpdateView | null> {
  const res = await opts.fetch(opts.url ?? RELEASES_API, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'TuneLoader' },
  });
  if (res.status === 404) return null; // nothing published yet
  if (!res.ok) throw new Error(`update check: HTTP ${res.status}`);
  const rel = (await res.json()) as Release;
  if (rel.draft || rel.prerelease || !isNewer(rel.tag_name, opts.current)) return null;
  const pattern = assetPattern(opts.platform, opts.arch, opts.appImage);
  const asset = pattern ? rel.assets?.find((a) => pattern.test(a.name)) : undefined;
  return {
    version: rel.tag_name.replace(/^v/, ''),
    pageUrl: rel.html_url,
    downloadUrl: asset?.browser_download_url ?? null,
    fileName: asset?.name ?? null,
  };
}

/** Checks at start and once a day; remembers the answer for the Grown-ups screen. */
export class UpdateWatcher {
  private found: UpdateView | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly check: () => Promise<UpdateView | null>,
    private readonly log: (level: 'info' | 'warn', message: string) => void,
    private readonly openExternal: (url: string) => Promise<void>,
    /** Tell the window: the check may finish long after it opened. */
    private readonly onFound: (update: UpdateView) => void = () => {},
  ) {}

  start(intervalMs = 24 * 60 * 60 * 1000): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async refresh(): Promise<UpdateView | null> {
    try {
      this.found = await this.check();
      if (this.found) {
        this.log('info', `update available: ${this.found.version}`);
        this.onFound(this.found);
      }
    } catch (err) {
      this.log('warn', `update check failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return this.found;
  }

  status(): UpdateView | null {
    return this.found;
  }

  /** Opens the download (or release page) in the browser. Only ever a github.com https URL. */
  async open(): Promise<null> {
    const url = this.found?.downloadUrl ?? this.found?.pageUrl;
    if (!url) throw new Error('no update to open');
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.hostname !== 'github.com') {
      throw new Error(`refusing to open ${u.origin}`);
    }
    await this.openExternal(u.toString());
    return null;
  }
}
