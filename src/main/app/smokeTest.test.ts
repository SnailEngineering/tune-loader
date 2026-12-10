import { describe, expect, it } from 'vitest';
import { runSmokeTest, SMOKE_OK } from './smokeTest';

function logger() {
  const lines: string[] = [];
  return { lines, log: (level: string, message: string) => lines.push(`${level}: ${message}`) };
}

describe('runSmokeTest', () => {
  it('passes when the renderer loads and the provider lists', async () => {
    const l = logger();
    const code = await runSmokeTest({
      rendererReady: async () => true,
      listCards: async () => [{}, {}],
      log: l.log,
    });
    expect(code).toBe(0);
    expect(l.lines).toEqual([`info: ${SMOKE_OK}: renderer loaded, 2 volume(s) listed`]);
  });

  it('fails when the renderer does not load', async () => {
    const l = logger();
    const code = await runSmokeTest({
      rendererReady: async () => false,
      listCards: async () => [],
      log: l.log,
    });
    expect(code).toBe(1);
    expect(l.lines[0]).toMatch(/^error: smoke failed: renderer did not load/);
  });

  it('fails when the provider throws', async () => {
    const l = logger();
    const code = await runSmokeTest({
      rendererReady: async () => true,
      listCards: async () => {
        throw new Error('lsblk: not found');
      },
      log: l.log,
    });
    expect(code).toBe(1);
    expect(l.lines[0]).toContain('lsblk: not found');
  });

  it('fails on a hang', async () => {
    const l = logger();
    const code = await runSmokeTest({
      rendererReady: () => new Promise(() => undefined),
      listCards: async () => [],
      log: l.log,
      timeoutMs: 20,
    });
    expect(code).toBe(1);
    expect(l.lines[0]).toContain('timed out');
  });
});
