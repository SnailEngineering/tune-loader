import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface DevCredentials {
  server: string;
  serverId: string;
  version: string;
  admin: { name: string; password: string };
  kids: { name: string; password: string; userId: string; libraries: string[] }[];
}

/** Credentials written by `npm run dev:jellyfin`, or null when the dev server isn't set up. */
export async function devServer(): Promise<DevCredentials | null> {
  const file = resolve('.dev/jellyfin/credentials.json');
  if (!existsSync(file)) return null;
  const creds = JSON.parse(readFileSync(file, 'utf8')) as DevCredentials;
  try {
    const res = await fetch(`${creds.server}/System/Info/Public`, {
      signal: AbortSignal.timeout(2000),
    });
    return res.ok ? creds : null;
  } catch {
    return null;
  }
}
