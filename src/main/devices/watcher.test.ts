import { describe, expect, it, vi } from 'vitest';
import type { CardManifest } from '@shared/schemas/manifest';
import type { SafetyContext } from './safety';
import type { DeviceProvider, VolumeInfo } from './types';
import { DeviceWatcher } from './watcher';

const vol = (id: string, over: Partial<VolumeInfo> = {}): VolumeInfo => ({
  id,
  devicePath: `/dev/${id}`,
  wholeDisk: id,
  mountPoint: `/Volumes/${id}`,
  label: id.toUpperCase(),
  fsType: 'vfat',
  sizeBytes: 32e9,
  removable: true,
  internal: false,
  virtual: false,
  writable: true,
  bus: 'USB',
  hostsSystem: false,
  ...over,
});

const ctx: SafetyContext = {
  maxEligibleBytes: 256e9,
  trustedVolumeIds: [],
  appPaths: [],
  allowVirtual: false,
};

function setup(volumes: VolumeInfo[], manifests: Record<string, Partial<CardManifest>> = {}) {
  const list = { current: volumes };
  const provider: DeviceProvider = {
    name: 't',
    list: async () => list.current,
    eject: async () => {},
  };
  const onChange = vi.fn();
  const w = new DeviceWatcher({
    provider,
    safety: () => ctx,
    readManifest: async (mount) => (manifests[mount] as CardManifest) ?? null,
    matchProfile: (o) => (o.profileId === 'p-local' ? 'p-local' : null),
    freeBytes: async () => 1e9,
    onChange,
  });
  return { w, list, onChange };
}

describe('DeviceWatcher', () => {
  it('emits eligible cards with owners, and hint-only cards with problems', async () => {
    const { w, onChange } = setup(
      [
        vol('sd1'),
        vol('ntfs', { fsType: 'ntfs' }),
        vol('sys', { hostsSystem: true }),
        vol('img', { virtual: true }),
      ],
      {
        '/Volumes/sd1': {
          cardId: 'c1',
          owner: { profileId: 'p-local', name: 'Ava', avatar: 'fox', color: '#FF7A00' },
        },
      },
    );
    const cards = await w.poll();
    expect(cards.map((c) => [c.volumeId, c.cardId, c.localProfileId, c.problems])).toEqual([
      ['ntfs', null, null, ['unsupported-fs']],
      ['sd1', 'c1', 'p-local', []],
    ]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('only emits when membership or identity changes', async () => {
    const { w, list, onChange } = setup([vol('sd1')]);
    await w.poll();
    await w.poll();
    expect(onChange).toHaveBeenCalledTimes(1);
    list.current = [];
    await w.poll();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1]![0]).toEqual([]);
  });

  it('survives provider errors and keeps the last list', async () => {
    const { w } = setup([vol('sd1')]);
    await w.poll();
    const errors: unknown[] = [];
    const broken = new DeviceWatcher({
      provider: {
        name: 'x',
        list: async () => Promise.reject(new Error('diskutil died')),
        eject: async () => {},
      },
      safety: () => ctx,
      readManifest: async () => null,
      matchProfile: () => null,
      onChange: () => {},
      onError: (e) => errors.push(e),
    });
    expect(await broken.poll()).toEqual([]);
    expect(errors).toHaveLength(1);
  });
});
