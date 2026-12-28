import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import { z } from 'zod';
import { NetError } from '../net/errors';
import { atomicWriteJson, readJson } from '../storage/atomicJson';

/** Playlists a kid makes on a folder source. They live in app data, never in the music folder. */

const File = z.object({
  schema: z.literal(1),
  playlists: z.array(z.object({ id: z.string(), name: z.string(), trackIds: z.array(z.string()) })),
});
export type StoredPlaylist = z.infer<typeof File>['playlists'][number];

export class PlaylistStore {
  private writing: Promise<unknown> = Promise.resolve();

  private warned = false;

  constructor(
    private readonly path: string,
    private readonly log?: (level: 'warn', message: string) => void,
  ) {}

  /** An unreadable file counts as empty here. It is put by before anything is written over it. */
  async list(): Promise<StoredPlaylist[]> {
    return this.playlistsIn(await this.read());
  }

  private read() {
    return readJson(this.path, (raw) => File.parse(raw));
  }

  private playlistsIn(read: Awaited<ReturnType<PlaylistStore['read']>>): StoredPlaylist[] {
    if (read.state === 'ok') return read.value.playlists;
    if (read.state === 'unreadable' && !this.warned) {
      this.warned = true;
      this.log?.('warn', `playlists could not be read: ${this.path}`);
    }
    return [];
  }

  async create(name: string, trackIds: string[]): Promise<string> {
    const id = `pl-${randomUUID()}`;
    await this.change((all) => void all.push({ id, name, trackIds: [...new Set(trackIds)] }));
    return id;
  }

  async remove(id: string): Promise<void> {
    await this.change((all) => {
      all.splice(all.indexOf(this.find(all, id)), 1);
    });
  }

  /** Change one playlist. Writes are serialized. */
  async update(id: string, fn: (p: StoredPlaylist) => void): Promise<void> {
    await this.change((all) => fn(this.find(all, id)));
  }

  private find(all: StoredPlaylist[], id: string): StoredPlaylist {
    const p = all.find((x) => x.id === id);
    if (!p) throw new NetError('not-found', 'No such playlist');
    return p;
  }

  private change(fn: (all: StoredPlaylist[]) => void): Promise<void> {
    const run = this.writing.then(async () => {
      const read = await this.read();
      // It may be fine the next time: better to try again than to write an older or empty list
      // over it.
      if (read.state !== 'missing' && read.err) throw read.err;
      const playlists = this.playlistsIn(read);
      fn(playlists);
      await mkdir(dirname(this.path), { recursive: true });
      const keepUnreadable = (raw: unknown) => File.parse(raw);
      await atomicWriteJson(this.path, { schema: 1, playlists }, { keepUnreadable });
    });
    this.writing = run.catch(() => undefined);
    return run;
  }
}

/** `.m3u` files are UTF-8 or, from older programs, Windows-1252. */
function decode(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/**
 * The songs an `.m3u` names, as paths inside the music folder (NFC). Nothing is opened: callers
 * look the paths up in the index, so entries pointing elsewhere simply don't match.
 */
export async function readM3u(abs: string, rel: string, root: string): Promise<string[]> {
  const slashes = (s: string) => s.replaceAll('\\', '/').normalize('NFC');
  const base = `${slashes(root).replace(/\/+$/, '')}/`;
  return decode(await readFile(abs))
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map(slashes)
    .map((l) =>
      l.toLowerCase().startsWith(base.toLowerCase())
        ? l.slice(base.length)
        : posix.normalize(posix.join(posix.dirname(slashes(rel)), l)),
    );
}
