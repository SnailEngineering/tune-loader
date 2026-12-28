import { describe, expect, it, vi } from 'vitest';
import { previewUrl } from '@shared/ipc';
import { parsePreviewUrl, servePreview } from './preview';

describe('parsePreviewUrl', () => {
  it('accepts track ids only', () => {
    expect(parsePreviewUrl('jfaudio://track/abc-123')).toEqual({ trackId: 'abc-123' });
    const again = previewUrl({ id: 'abc-123', previewFrom: { startS: 2, endS: 5 } }, 1);
    expect(again).toBe('jfaudio://track/abc-123?try=1#t=2,5');
    expect(parsePreviewUrl(again)).toEqual({ trackId: 'abc-123' });
    expect(parsePreviewUrl('jfaudio://track/..%2F..%2Fetc')).toBeNull();
    expect(parsePreviewUrl('jfaudio://other/abc')).toBeNull();
    expect(parsePreviewUrl('jfimg://track/abc')).toBeNull();
    expect(parsePreviewUrl('not a url')).toBeNull();
  });
});

describe('servePreview', () => {
  const upstream = () =>
    new Response('abc', {
      status: 206,
      headers: {
        'content-type': 'audio/flac',
        'content-range': 'bytes 0-2/100',
        'accept-ranges': 'bytes',
        'set-cookie': 'secret=1',
        'x-jellyfin-thing': 'no',
      },
    });

  it('passes a Range through and copies only safe headers back', async () => {
    const fetchPreview = vi.fn(async () => upstream());
    const res = await servePreview(
      new Request('jfaudio://track/t1', { headers: { Range: 'bytes=0-2' } }),
      fetchPreview,
    );
    expect(fetchPreview).toHaveBeenCalledWith('t1', 'bytes=0-2', expect.anything());
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-2/100');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('x-jellyfin-thing')).toBeNull();
    expect(await res.text()).toBe('abc');
  });

  it('drops odd Range values and rejects bad URLs', async () => {
    const fetchPreview = vi.fn(async () => upstream());
    await servePreview(
      new Request('jfaudio://track/t1', { headers: { Range: 'bytes=0-2, 5-9' } }),
      fetchPreview,
    );
    expect(fetchPreview).toHaveBeenCalledWith('t1', undefined, expect.anything());
    expect((await servePreview(new Request('jfaudio://evil/x'), fetchPreview)).status).toBe(400);
  });

  it('maps a failed fetch to 404', async () => {
    const res = await servePreview(new Request('jfaudio://track/t1'), async () => {
      throw new Error('nope');
    });
    expect(res.status).toBe(404);
  });
});
