import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import NodeID3 from 'node-id3';

export const FIXTURES = resolve(import.meta.dirname, 'fixtures/music');
export const COVER = readFileSync(join(FIXTURES, 'cover.jpg'));

/** Put a 3-second MP3 with the given tags (none = untagged) at `root/rel`. */
export function song(root: string, rel: string, tags?: NodeID3.Tags): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  copyFileSync(join(FIXTURES, 'tone.mp3'), abs);
  if (tags && NodeID3.write(tags, abs) !== true) throw new Error(`could not tag ${rel}`);
}

export function copyFixture(name: string, root: string, rel: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  copyFileSync(join(FIXTURES, name), join(root, rel));
}
