import { mkdir, open, readFile, readdir, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Track } from '@shared/library';
import type { SourceKind } from '@shared/schemas/common';
import { selectionKey, type CardManifest } from '@shared/schemas/manifest';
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

const spelled = (name: string) => name.normalize('NFC').toLowerCase();

/** Names in `Playlists/` that the card's list doesn't call ours: the family's own, mostly. */
async function othersIn(root: string, listed: Set<string>): Promise<string[]> {
  const names = await readdir(root).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  return names.filter((n) => !listed.has(spelled(n)));
}

const HEADER = '#EXTM3U';

/**
 * A playlist file that only grows: lines for songs still on the card stay as they are, and new
 * songs go at the end. Unchanged if there is nothing new.
 */
function appendM3u(
  old: string,
  entries: Parameters<typeof renderM3u>[0],
  onCard: Set<string>,
): string {
  const kept: string[] = [];
  const listed = new Set<string>();
  let info = '';
  for (const line of old.split(/\r?\n/)) {
    if (line.startsWith('#EXTINF')) info = line;
    else if (line.startsWith('../') && onCard.has(line.slice(3))) {
      kept.push(info, line);
      listed.add(line.slice(3));
    }
  }
  const added = renderM3u(entries.filter((e) => !listed.has(e.path)));
  return [HEADER, ...kept.filter(Boolean), ...added.split('\r\n').slice(1)].join('\r\n');
}

/**
 * Write wanted playlists and remove ones we wrote before that aren't wanted any more. One whose
 * pick is `pinned` (still picked, but its source can't be asked for it) stays as it is. A new one
 * never takes the name of a file that isn't ours, unless that file already says the same. One in
 * `appendOnly` has songs on the card that the source no longer lists for this kid: those stay in
 * its file.
 */
export async function writePlaylists(
  manifest: CardManifest,
  wanted: DesiredPlaylist[],
  mount: string,
  preset: PlayerPreset,
  pinned: Set<string> = new Set(),
  appendOnly: Set<string> = new Set(),
): Promise<CardManifest['playlists']> {
  const root = cardPath(mount, PLAYLIST_DIR);
  const ext = preset.playlists === 'm3u8' ? 'm3u8' : 'm3u';
  const keep = preset.playlists === 'none' ? [] : wanted;
  const previous = new Map(manifest.playlists.map((p) => [`${p.serverId}:${p.id}`, p.path]));
  const byItem = new Map(manifest.files.map((f) => [f.itemId, f.path]));
  // Names spoken for: our earlier files, then each one chosen below.
  const taken = new Set(manifest.playlists.map((p) => spelled(p.path.split('/').pop()!)));
  const others = keep.length ? await othersIn(root, taken) : [];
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
    let text = renderM3u(entries);
    let fileName = previous.get(`${pl.serverId}:${pl.id}`)?.split('/').pop();
    if (!fileName) {
      const differing = new Set(taken);
      for (const name of others) {
        const theirs = await readFile(cardPath(mount, `${PLAYLIST_DIR}/${name}`), 'utf8').catch(
          () => null,
        );
        if (theirs !== text) differing.add(spelled(name));
      }
      fileName = dedupe(
        sanitizeFilename(pl.name, ext, {
          asciiOnly: manifest.layout.asciiOnly || preset.asciiOnly,
        }),
        differing,
      );
    }
    taken.add(spelled(fileName));
    const rel = `${PLAYLIST_DIR}/${fileName}`;
    const abs = cardPath(mount, rel);
    await assertInside([root], abs);
    await mkdir(dirname(abs), { recursive: true });
    const record = { source: pl.source, serverId: pl.serverId, id: pl.id, path: rel };
    const key = selectionKey({ ...pl, type: 'Playlist' });
    const holdsMore = () =>
      manifest.files.some(
        (f) => f.ownedBy.includes(key) && !pl.tracks.some((t) => t.id === f.itemId),
      );
    if (appendOnly.has(key) && holdsMore()) {
      const old = await readFile(abs, 'utf8').catch(() => null);
      if (old !== null) {
        text = appendM3u(old, entries, new Set(manifest.files.map((f) => f.path)));
        if (text === old) {
          result.push(record);
          continue;
        }
      }
    }
    const fh = await open(abs, 'w');
    try {
      await fh.writeFile(text, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    result.push(record);
  }

  for (const p of manifest.playlists)
    if (pinned.has(selectionKey({ ...p, type: 'Playlist' }))) result.push(p);

  const now = new Set(result.map((p) => p.path));
  for (const p of manifest.playlists) {
    if (now.has(p.path)) continue;
    const abs = cardPath(mount, p.path);
    await assertInside([root], abs);
    await unlink(abs).catch(() => undefined);
  }
  return result;
}
