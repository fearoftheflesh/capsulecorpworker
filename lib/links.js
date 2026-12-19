import { arcs } from './albums.js';

const encoder = new TextEncoder();
const lifetime = 3 * 60 * 60;
const nowSeconds = () => Math.floor(Date.now() / 1000);

async function signingKey(secret) {
  if (!secret || secret.trim().length < 32) throw Error('Missing or short signing secret');
  return crypto.subtle.importKey('raw', encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

// The signature prefix selects one allowlisted album. Bind its actual ID to the MAC.
function payload(index, path, exp) {
  return encoder.encode(['v1', arcs[index].album, path, exp].join('\n'));
}

export async function createLinks(index, id, env, now = nowSeconds()) {
  if (!Number.isInteger(index) || !arcs[index] || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw Error('Invalid episode');
  }
  const worker = new URL(env.STREAM_WORKER_URL);
  if (worker.protocol !== 'https:' || worker.pathname !== '/' || worker.search ||
      worker.hash || worker.username || worker.password) throw Error('Invalid Worker origin');
  const key = await signingKey(env.STREAM_SIGNING_SECRET);
  const exp = now + lifetime;
  async function link(path) {
    const mac = await crypto.subtle.sign('HMAC', key, payload(index, path, exp));
    const hex = Array.from(new Uint8Array(mac), b => b.toString(16).padStart(2, '0')).join('');
    return worker.origin + path + '?exp=' + exp + '&sig=' + index + '.' + hex;
  }
  const [watch, download] = await Promise.all([link('/watch/' + id + '.mp4'), link('/download/' + id)]);
  return { watch, download, exp };
}

export async function verifyLink(url, secret, now = nowSeconds()) {
  const path = url.pathname;
  const watch = path.match(/^\/watch\/([A-Za-z0-9_-]{1,64})\.mp4$/);
  const download = path.match(/^\/download\/([A-Za-z0-9_-]{1,64})$/);
  if (!(watch || download) || url.searchParams.size !== 2) return null;
  const exp = url.searchParams.get('exp');
  const token = url.searchParams.get('sig')?.match(/^(\d)\.([a-f0-9]{64})$/);
  if (!token || !/^\d{10}$/.test(exp) || +exp <= now || +exp > now + lifetime + 60) return null;
  const index = Number(token[1]);
  if (!arcs[index]) return null;
  const signature = Uint8Array.from(token[2].match(/../g), byte => parseInt(byte, 16));
  const ok = await crypto.subtle.verify('HMAC', await signingKey(secret), signature, payload(index, path, exp));
  return ok ? { index, id: (watch || download)[1], download: !!download } : null;
}
