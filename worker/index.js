import { createLibrary } from '../lib/albums.js';
import { verifyLink } from '../lib/links.js';

const library = createLibrary(60_000);
const baseHeaders = {
  'Cache-Control': 'private, no-store, no-transform',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range, Content-Disposition',
};

function fail(status, headers = {}) {
  return new Response(null, { status, headers: { ...baseHeaders, ...headers } });
}

function unsatisfiable(file) {
  return fail(416, { 'Content-Range': 'bytes */' + file.size, 'Accept-Ranges': 'bytes' });
}

async function deliver(request, file, download, authorization) {
  const headers = new Headers({ Authorization: authorization, 'Accept-Encoding': 'identity' });
  const range = request.headers.get('Range');
  if (range !== null) {
    if (!/^bytes=(?:\d+-\d*|-\d+)$/i.test(range)) return unsatisfiable(file);
    headers.set('Range', range);
  }
  const ifRange = request.headers.get('If-Range');
  if (range && ifRange) headers.set('If-Range', ifRange);

  // Never forward viewer credentials or follow redirects with the account key.
  const upstream = await fetch('https://pixeldrain.com/api/file/' + file.id, {
    method: request.method, headers, redirect: 'manual',
  });
  const type = upstream.headers.get('Content-Type')?.split(';')[0].toLowerCase();
  const partial = upstream.status === 206;
  const contentRange = upstream.headers.get('Content-Range');
  if (![200, 206].includes(upstream.status) || !['video/mp4', 'application/octet-stream'].includes(type) ||
      (partial && !/^bytes \d+-\d+\/\d+$/.test(contentRange))) {
    await upstream.body?.cancel();
    if (upstream.status === 416) return unsatisfiable(file);
    if ([404, 410, 429].includes(upstream.status)) return fail(upstream.status);
    return fail(502);
  }

  const filename = file.name.replace(/[^a-zA-Z0-9 ._()[\]-]/g, '_');
  const out = new Headers(baseHeaders);
  out.set('Content-Type', 'video/mp4');
  out.set('Accept-Ranges', 'bytes');
  out.set('Content-Disposition', (download ? 'attachment' : 'inline') + '; filename="' + filename + '"');
  if (partial) out.set('Content-Range', contentRange);
  for (const key of ['Content-Length', 'ETag', 'Last-Modified']) {
    if (upstream.headers.has(key)) out.set(key, upstream.headers.get(key));
  }
  // Returning the original body lets workerd pipe the stream with backpressure.
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers: out });
}

export default {
  async fetch(request, env) {
    if (!['GET', 'HEAD'].includes(request.method)) return fail(405, { Allow: 'GET, HEAD' });
    if (!env.PIXELDRAIN_API_KEY || !env.STREAM_SIGNING_SECRET) return fail(503);
    try {
      const link = await verifyLink(new URL(request.url), env.STREAM_SIGNING_SECRET);
      if (!link) return fail(403);
      const authorization = 'Basic ' + btoa(':' + env.PIXELDRAIN_API_KEY);
      const files = await library(link.index, authorization);
      const file = files.find(f => f.id === link.id);
      if (!file) return fail(404);
      return await deliver(request, file, link.download, authorization);
    } catch {
      // A failed API call may include sensitive details. Keep errors opaque.
      return fail(502);
    }
  },
};
