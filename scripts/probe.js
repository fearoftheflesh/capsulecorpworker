// Uses the Vercel settings only. Never print the bearer links.
import { createLinks } from '../lib/links.js';
import { createLibrary } from '../lib/albums.js';

async function check(url, method, disposition) {
  const range = method === 'GET';
  const res = await fetch(url, {
    method, headers: range ? { Range: 'bytes=0-31' } : {},
    signal: AbortSignal.timeout(15000), redirect: 'manual',
  });
  const ok = res.status === (range ? 206 : 200)
    && res.headers.get('content-type') === 'video/mp4'
    && res.headers.get('accept-ranges') === 'bytes'
    && res.headers.get('content-disposition')?.startsWith(disposition + ';')
    && (!range || /^bytes 0-31\/\d+$/.test(res.headers.get('content-range')));
  if (!ok) {
    await res.body?.cancel();
    throw Error(method + ' returned ' + res.status + ' or unexpected media headers.');
  }
  if (range) {
    const reader = res.body.getReader();
    let size = 0;
    try {
      while (size <= 32) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
      }
    } finally { await reader.cancel(); }
    if (size !== 32) throw Error('Unexpected range length.');
  }
  console.log(method, disposition, res.status, 'OK');
}

try {
  const [first] = await createLibrary(0)(0);
  const urls = await createLinks(0, first.id, process.env);
  await check(urls.watch, 'HEAD', 'inline');
  await check(urls.watch, 'GET', 'inline');
  await check(urls.download, 'HEAD', 'attachment');
} catch (e) {
  const safe = /^(HEAD|GET) returned \d{3} or unexpected media headers\.$/.test(e.message);
  console.error(safe ? e.message : 'Probe failed. Check .env.local, Worker deployment, and Pixeldrain availability.');
  process.exitCode = 1;
}
