import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { Readable } from 'node:stream';
import handler, { catalog, view, update } from './api/interactions.js';
import { verifyLink } from './lib/links.js';

const env = { STREAM_WORKER_URL: 'https://worker.example/', STREAM_SIGNING_SECRET: 'a'.repeat(64) };
const episode = (ep, id) => ({
  id, name: `Dragon Ball Z Recut - ${ep} [V3].mp4`, size: 1_000_000,
});

test('V3 filtering, alternate cuts, half episodes, final page and navigation', async () => {
  const files = catalog([episode('049 Alt', 'a'), { id: 'b', name: '049 [V2].mp4' },
    { id: 'c', name: 'Dragon Ball Z Recut - 026.5 [V3[Pixeldrain].mp4' },
    episode('050.5', 'd'), episode('128', 'e'), { id: 'x', name: '050 [V3].avi' }]);
  assert.deepEqual(files.map(f => f.ep), [26.5, 49, 50.5, 128]);
  const menu = await view(files, 'arc', '1');
  assert.match(menu.components[0].content, /1.0 MB/);
  assert.equal(menu.components[1].components[0].options.length, 3);
  assert.match((await view(files, 'arc', '3')).components[0].content, /128/);
  const many = catalog(Array.from({ length: 21 }, (_, i) => episode(i + 17, 'f' + i)));
  const first = await view(many, 'arc', '1');
  assert.equal(first.components[1].components[0].options.length, 20);
  const next = first.components[2].components[0].custom_id;
  const second = await view(many, next);
  assert.equal(second.components[2].components[0].custom_id, 'page:1:0');
  const player = await view(many, second.components[1].components[0].custom_id, 'f20', env);
  assert.equal(player.components[2].components[2].custom_id, next);
});

test('gallery and Watch use the same signed MP4, Download has a different signature', async () => {
  const files = catalog([episode('001', 'pGqcwUSs')]);
  const data = await view(files, 'episode:0:0', 'pGqcwUSs', env);
  assert.equal(data.flags, 32768);
  assert(!('content' in data || 'embeds' in data));
  assert.deepEqual(data.components.map(c => c.type), [10, 12, 1]);
  const [watch, download, back] = data.components[2].components;
  assert.equal(watch.url, data.components[1].items[0].media.url);
  assert.match(watch.url, /^https:\/\/worker\.example\/watch\/pGqcwUSs\.mp4\?exp=/);
  assert.match(download.url, /\/download\/pGqcwUSs\?exp=/);
  assert.equal(back.custom_id, 'page:0:0');
  assert.equal((await verifyLink(new URL(download.url), env.STREAM_SIGNING_SECRET)).download, true);
  assert(!JSON.stringify(data).includes(env.STREAM_SIGNING_SECRET));
  assert.equal((await view(files, 'episode:1:0', 'pGqcwUSs', env)).components.length, 2);
  assert.match((await view(files, 'episode:0:0', 'pGqcwUSs', {})).components[0].content, /not configured/);
});

test('signed Discord interactions enforce the allowlist and keep /browse private', async t => {
  const keys = generateKeyPairSync('ed25519');
  const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  t.mock.property(process, 'env', { ...process.env, DISCORD_PUBLIC_KEY: publicKey, ALLOWED_USER_IDS: '123' });
  async function call(i, valid = true) {
    const raw = Buffer.from(JSON.stringify(i));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = sign(null, Buffer.concat([Buffer.from(timestamp), raw]), keys.privateKey);
    const req = Readable.from([raw]);
    req.method = 'POST';
    req.headers = { 'x-signature-timestamp': timestamp, 'x-signature-ed25519': valid ? signature.toString('hex') : '' };
    return handler(req, { json: x => x, status: n => ({ end: () => n }) });
  }
  assert.equal(await call({ type: 1 }, false), 401);
  assert.deepEqual(await call({ type: 1 }), { type: 1 });
  assert.equal((await call({ type: 2, user: { id: '999' } })).data.content, 'Access denied.');
  const home = await call({ type: 2, member: { user: { id: '123' } } });
  assert.equal(home.data.flags, 32768 | 64);
  assert.equal(home.data.components[1].components[0].options.length, 4);
  const legacy = await call({ type: 3, user: { id: '123' }, message: { content: 'Old menu' }, data: { custom_id: 'home' } });
  assert.equal(legacy.data.content, null);
});

test('if Discord rejects external media, edit the same private message with working buttons', async t => {
  t.mock.property(process, 'env', { ...process.env, ...env });
  const patches = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === 'https://pixeldrain.com/api/list/tynRWbzv') {
      assert.deepEqual(opts.headers, {});
      return Response.json({ id: 'tynRWbzv', files: [episode('001', 'pGqcwUSs')] });
    }
    assert.equal(url, 'https://discord.com/api/v10/webhooks/app/test/messages/@original');
    assert.equal(opts.method, 'PATCH');
    patches.push(JSON.parse(opts.body));
    return new Response(null, { status: patches.length === 1 ? 400 : 200 });
  });
  await update({ application_id: 'app', token: 'test', data: { custom_id: 'episode:0:0', values: ['pGqcwUSs'] } });
  assert.deepEqual(patches.map(p => p.components[1].type), [12, 10]);
  assert.deepEqual(patches[1].components[2], patches[0].components[2]);
});
