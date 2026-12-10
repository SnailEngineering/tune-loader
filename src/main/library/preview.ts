/**
 * Song preview behind the `jfaudio://` protocol (PLAN Q22): the renderer plays
 * `jfaudio://track/<id>`; main fetches it from Jellyfin with the kid's token and passes Range
 * requests through so seeking works. Only a few safe headers are copied back.
 */

export function parsePreviewUrl(url: string): { trackId: string } | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'jfaudio:' || u.hostname !== 'track') return null;
    const trackId = decodeURIComponent(u.pathname.replace(/^\//, ''));
    return /^[A-Za-z0-9-]{1,64}$/.test(trackId) ? { trackId } : null;
  } catch {
    return null;
  }
}

const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
const RANGE = /^bytes=\d*-\d*$/;

export async function servePreview(
  request: Request,
  fetchPreview: (trackId: string, range?: string, signal?: AbortSignal) => Promise<Response>,
): Promise<Response> {
  const parsed = parsePreviewUrl(request.url);
  if (!parsed || request.method !== 'GET') return new Response(null, { status: 400 });
  const range = request.headers.get('range') ?? undefined;
  try {
    const upstream = await fetchPreview(
      parsed.trackId,
      range && RANGE.test(range) ? range : undefined,
      request.signal,
    );
    const headers = new Headers();
    for (const h of PASS_HEADERS) {
      const v = upstream.headers.get(h);
      if (v) headers.set(h, v);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch {
    return new Response(null, { status: 404 });
  }
}
