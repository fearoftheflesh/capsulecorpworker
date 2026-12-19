import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { createLinks, verifyLink } from '../lib/links.js';

const env = {
  STREAM_SIGNING_SECRET: 'test'.repeat(12), STREAM_WORKER_URL: 'https://worker.example',
  PIXELDRAIN_API_KEY: 'dummy-test-key',
};
const links = await createLinks(0, 'pGqcwUSs', env);
const call = (url, options) => worker.fetch(new Request(url, options), env);
const album = 'https://pixeldrain.com/api/list/tynRWbzv';
const file = 'https://pixeldrain.com/api/file/pGqcwUSs';

function mockOrigin(t, media) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push(url);
    const headers = new Headers(opts.headers);
    assert.equal(headers.get('Authorization'), 'Basic ' + btoa(':' + env.PIXELDRAIN_API_KEY));
    assert(!headers.has('cookie'));
    if (url === album) {
      return Response.json({ id: 'tynRWbzv', files: [
        { id: 'pGqcwUSs', name: '001 [V3].mp4', size: 50 },
        { id: 'wrongArc', name: '018 [V3].mp4', size: 50 },
      ] });
    }
    assert.equal(url, file);
    assert.equal(opts.redirect, 'manual');
    return media(opts.method, headers);
  });
  return calls;
}

test('three-hour links bind the file, operation, album and expiration', async () => {
  const now = 1797649200;
  const { watch, exp } = await createLinks(0, 'pGqcwUSs', env, now);
  assert.equal(exp - now, 10_800);
  assert.deepEqual(await verifyLink(new URL(watch), env.STREAM_SIGNING_SECRET, exp - 1),
    { id: 'pGqcwUSs', index: 0, download: false });
  assert.equal(await verifyLink(new URL(watch), env.STREAM_SIGNING_SECRET, exp), null);
  assert.equal(await verifyLink(new URL(watch), 'z'.repeat(48), now), null);
  await assert.rejects(createLinks(0, 'test', { ...env, STREAM_WORKER_URL: 'http://test.example' }));
  await assert.rejects(createLinks(0, 'test', { ...env, STREAM_SIGNING_SECRET: 'short' }));
});

test('invalid requests never contact Pixeldrain', async t => {
  const calls = mockOrigin(t);
  for (const url of [
    links.watch.replace('pGqcwUSs', 'fake'),
    links.watch.replace('watch/pGqcwUSs.mp4', 'download/pGqcwUSs'),
    links.watch.replace('sig=0.', 'sig=1.'),
    links.watch.replace(String(links.exp), String(links.exp + 1)),
    links.watch + '&exp=' + links.exp,
    links.watch.split('?')[0],
    (await createLinks(0, 'pGqcwUSs', env, 1700000000)).watch,
  ]) assert.equal((await call(url)).status, 403);
  assert.equal((await call(links.watch, { method: 'POST' })).status, 405);
  assert.equal((await worker.fetch(new Request(links.watch), {})).status, 503);
  assert.equal(calls.length, 0);
});

test('even a signed URL must match the configured album and catalog', async t => {
  const calls = mockOrigin(t);
  for (const id of ['missing', 'wrongArc']) {
    assert.equal((await call((await createLinks(0, id, env)).watch)).status, 404);
  }
  assert.deepEqual(calls, [album]);
});

test('passes byte ranges through, keeping the original stream and safe headers', async t => {
  let body;
  const calls = mockOrigin(t, (method, headers) => {
    assert.equal(method, 'GET');
    assert.equal(headers.get('Range'), 'bytes=5-7');
    assert.equal(headers.get('If-Range'), '"test"');
    const r = new Response('abc', { status: 206, headers: {
      'Content-Type': 'video/mp4', 'Content-Length': '3', 'Content-Range': 'bytes 5-7/50',
      'Set-Cookie': 'private=123', 'X-Internal': 'private', ETag: '"test"',
    } });
    body = r.body;
    return r;
  });
  const r = await call(links.watch, { headers: {
    Range: 'bytes=5-7', 'If-Range': '"test"', Cookie: 'ignored', Authorization: 'ignored',
  } });
  assert.equal(calls.at(-1), file);
  assert.equal(r.status, 206);
  assert.equal(r.body, body);
  assert.equal(r.headers.get('Content-Range'), 'bytes 5-7/50');
  assert.equal(r.headers.get('Content-Length'), '3');
  assert.equal(r.headers.get('Accept-Ranges'), 'bytes');
  assert.match(r.headers.get('Content-Disposition'), /^inline;/);
  assert.equal(r.headers.get('Content-Type'), 'video/mp4');
  assert.match(r.headers.get('Cache-Control'), /no-store/);
  assert(!r.headers.has('Set-Cookie') && !r.headers.has('X-Internal'));
  assert.equal(await r.text(), 'abc');
});

test('HEAD and download use distinct dispositions, and support suffix ranges', async t => {
  const calls = mockOrigin(t, (method, headers) => {
    if (method === 'HEAD') return new Response(null, { headers: { 'Content-Type': 'video/mp4', 'Content-Length': '50' } });
    assert.equal(headers.get('Range'), 'bytes=-2');
    return new Response('hi', { status: 206, headers: {
      'Content-Type': 'application/octet-stream', 'Content-Range': 'bytes 48-49/50', 'Content-Length': '2',
    } });
  });
  const head = await call(links.watch, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(head.headers.get('Content-Length'), '50');
  const r = await call(links.download, { headers: { Range: 'bytes=-2' } });
  assert.equal(r.status, 206);
  assert.match(r.headers.get('Content-Disposition'), /^attachment; filename="001 \[V3\]\.mp4"$/);
  assert.equal(await r.text(), 'hi');
  assert.equal(calls.filter(c => c === file).length, 2);
});

test('invalid and unsatisfiable ranges and upstream failures do not leak response bodies', async t => {
  let status = 416;
  mockOrigin(t, () => new Response('private detail', { status, headers: { Location: 'https://elsewhere.invalid' } }));
  for (const range of ['bytes=80-', 'bytes=0-2,5-6']) {
    const r = await call(links.watch, { headers: { Range: range } });
    assert.equal(r.status, 416);
    assert.equal(r.headers.get('Content-Range'), 'bytes */50');
  }
  for (status of [200, 302, 401, 404, 429, 500]) {
    const r = await call(links.watch);
    assert.equal(r.status, [404, 429].includes(status) ? status : 502);
    assert(!r.headers.has('Location'));
    assert.equal(await r.text(), '');
  }
});
