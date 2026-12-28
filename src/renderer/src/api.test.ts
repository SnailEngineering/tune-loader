import { describe, expect, it, vi } from 'vitest';
import type { ErrorCode } from '@shared/ipc';

vi.stubGlobal('window', { api: {} });
const { KID_TEXT, kidMessage } = await import('./api');

describe('kidMessage', () => {
  // That there is one for every code is checked by the type of KID_TEXT.
  it('has words of its own for everything but a bug, and none a kid would not know', () => {
    for (const [code, text] of Object.entries(KID_TEXT)) {
      expect(text, code).not.toMatch(/server|https|certificate|ffmpeg|account|network/i);
      if (code !== 'internal') expect(text, code).not.toMatch(/Oops/);
    }
  });

  it('falls back for a code it has never heard of', () => {
    expect(kidMessage({ code: 'new' as ErrorCode, message: '' })).toBe(KID_TEXT.internal);
  });
});
