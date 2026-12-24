import { mkdir, open, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Track } from '@shared/library';
import type { SourceKind } from '@shared/schemas/common';
import type { CardManifest } from '@shared/schemas/manifest';
import { assertInside, cardPath } from '../devices/confine';
import type { PlayerPreset } from './presets';
import { dedupe, sanitizeFilename } from './sanitize';

/**
 * Playlist files (PLAN §5.1): `Playlists/<Name>.m3u` with paths relative to the playlist
 * (`../Music/...`), UTF-8 without BOM, CRLF line endings for older firmware. Only songs that are
 * actually on the card are listed, in playlist order.
 */

export const PLAYLIST_DIR = 'Playlists';

export interface DesiredPlaylist {
  source: SourceKind;
  id: string;
  serverId: string;
  name: string;
  tracks: Track[];
}

export function renderM3u(
  tracks: { path: string; seconds: number; artist: string; title: string }[],
): string {
  const lines = ['#EXTM3U'];
  for (const t of tracks) {
    lines.push(`#EXTINF:${Math.round(t.seconds)},${t.artist} - ${t.title}`.replace(/[\r\n]/g, ' '));
    lines.push(`../${t.path}`);
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** Write wanted playlists and remove ones we wrote before that aren't wanted any more. */
export async function writePlaylists(
  manifest: CardManifest,
  wanted: DesiredPlaylist[],
  mount: string,
  preset: PlayerPreset,
): Promise<CardManifest['playlists']> {
  const root = cardPath(mount, PLAYLIST_DIR);
  const ext = preset.playlists === 'm3u8' ? 'm3u8' : 'm3u';
  const keep = preset.playlists === 'none' ? [] : wanted;
  const previous = new Map(manifest.playlists.map((p) => [`${p.serverId}:${p.id}`, p.path]));
  const byItem = new Map(manifest.files.map((f) => [f.itemId, f.path]));
  const taken = new Set<string>();
  const result: CardManifest['playlists'] = [];

  for (const pl of keep) {
    const entries = pl.tracks
      .filter((t) => byItem.has(t.id))
      .map((t) => ({
        path: byItem.get(t.id)!,
        seconds: t.durationMs / 1000,
        artist: t.artists.join(', ') || t.albumArtist,
        title: t.name,
      }));
    const before = previous.get(`${pl.serverId}:${pl.id}`);
    const fileName =
      before?.split('/').pop() ??
      dedupe(
        sanitizeFilename(pl.name, ext, {
          asciiOnly: manifest.layout.asciiOnly || preset.asciiOnly,
        }),
        taken,
      );
    taken.add(fileName.toLowerCase());
    const rel = `${PLAYLIST_DIR}/${fileName}`;
    const abs = cardPath(mount, rel);
    await assertInside([root], abs);
    await mkdir(dirname(abs), { recursive: true });
    const fh = await open(abs, 'w');
    try {
      await fh.writeFile(renderM3u(entries), 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    result.push({ source: pl.source, serverId: pl.serverId, id: pl.id, path: rel });
  }

  const now = new Set(result.map((p) => p.path));
  for (const p of manifest.playlists) {
    if (now.has(p.path)) continue;
    const abs = cardPath(mount, p.path);
    await assertInside([root], abs);
    await unlink(abs).catch(() => undefined);
  }
  return result;
}
