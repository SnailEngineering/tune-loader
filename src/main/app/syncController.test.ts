import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CardView } from '@shared/ipc';
import { CardStore } from '../cards/cardStore';
import type { VolumeInfo } from '../devices/types';
import { SyncController } from './syncController';

let base: string;
let mount: string;
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'picks-'));
  mount = join(base, 'CARD');
  mkdirSync(mount);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

it('quick taps all count', async () => {
  const cards = new CardStore(join(base, 'backups'), '0.0.1');
  await cards.claim(
    mount,
    { id: 'v', fsType: 'vfat', sizeBytes: 32e9 } as VolumeInfo,
    { profileId: 'p', name: 'Ava', avatar: 'fox', color: '#FF7A00' },
    { source: 'folder', id: 's', name: 'music' },
    { preset: 'innioasis-y2', musicRoot: 'Music', asciiOnly: false, sanitizerVersion: 1 },
  );
  const sync = new SyncController({
    cards,
    stagingRoot: join(base, 'staging'),
    push: () => undefined,
    log: () => undefined,
    player: () => ({ preset: 'innioasis-y2', bitrate: 320_000 }),
    toError: () => ({ code: 'internal', message: '' }),
  });
  const card = { volumeId: 'v', mountPoint: mount, sizeBytes: 32e9 } as CardView;
  const from = { source: 'folder' as const, serverId: 's' };
  const tap = (id: string, on = true) =>
    sync.setSelection(card, from, { type: 'MusicAlbum', id, name: id, on });
  await Promise.all([tap('a'), tap('b'), tap('c'), tap('b', false), tap('d')]);
  const { selections } = await sync.contents(card);
  expect(selections.map((s) => s.id)).toEqual(['a', 'c', 'd']);
});
