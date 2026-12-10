import { describe, expect, it } from 'vitest';
import { IpcChannels } from '@shared/ipc';
import { ping, registerIpcHandlers, type IpcMainLike } from './handlers';

function fakeIpc() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc: IpcMainLike = { handle: (channel, listener) => void handlers.set(channel, listener) };
  return {
    ipc,
    invoke: (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args),
  };
}

describe('ipc handlers', () => {
  it('ping round-trips', () => {
    const { ipc, invoke } = fakeIpc();
    registerIpcHandlers(ipc, {
      appInfo: () => ({ name: 'x', version: '1', platform: 'darwin', arch: 'arm64' }),
    });
    expect(invoke(IpcChannels.ping, 'hello')).toBe('pong: hello');
  });

  it('ping rejects non-strings and oversized input', () => {
    expect(() => ping(42)).toThrow(TypeError);
    expect(() => ping('x'.repeat(201))).toThrow(TypeError);
  });

  it('registers a handler for every channel', () => {
    const { ipc } = fakeIpc();
    const seen: string[] = [];
    registerIpcHandlers(
      { handle: (c, l) => (seen.push(c), ipc.handle(c, l)) },
      { appInfo: () => ({ name: '', version: '', platform: '', arch: '' }) },
    );
    expect(seen.sort()).toEqual(Object.values(IpcChannels).sort());
  });
});
