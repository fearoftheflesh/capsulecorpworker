import { verify, createPublicKey } from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { arcs, createLibrary, inArc } from '../lib/albums.js';
import { createLinks } from '../lib/links.js';
export { catalog } from '../lib/albums.js';

const library = createLibrary(300_000);
const EPHEMERAL = 64;
const COMPONENTS_V2 = 1 << 15;
const row = (...components) => ({ type: 1, components });
const button = (label, custom_id) => ({ type: 2, style: 2, label, custom_id });
const link = (label, url) => ({ type: 2, style: 5, label, url });
const menu = (custom_id, options) => row({ type: 3, custom_id, options });
const size = n => (Number(n) / 1e6).toFixed(1) + ' MB';
const text = content => ({ type: 10, content });
const message = (...components) => ({ flags: COMPONENTS_V2, components, allowed_mentions: { parse: [] } });
const homeButton = () => button('All arcs', 'home');

function home() {
  return message(text('**Dragon Ball Z Recut — V3**\nChoose an arc.'),
    menu('arc', arcs.map(({ name, min, max }, i) => ({
      label: name, value: String(i), description: `Episodes ${min}–${max}`,
    }))));
}

export async function view(files, id = 'home', value, env = process.env) {
  if (id === 'home') return home();
  if (id === 'arc') id = 'page:' + value + ':0';
  const [kind, index, page] = id.split(':');
  const a = Number(index), p = Number(page);
  if (!Number.isInteger(a) || !arcs[a] || !Number.isInteger(p) || p < 0) return home();
  const all = inArc(files, a);
  const items = all.slice(p * 20, p * 20 + 20);
  if (kind === 'page') {
    const lines = items.map(f => f.name + ' — ' + size(f.size));
    const title = `**${arcs[a].name}** — ${all.length} files`;
    const components = [text([title, ...lines].join('\n').slice(0, 1950))];
    if (items.length) components.push(menu(`episode:${a}:${p}`, items.map(f => ({
      label: f.name.slice(0, 100), value: f.id, description: size(f.size),
    }))));
    components.push(row(...[
      p > 0 && button('Previous', `page:${a}:${p - 1}`),
      (p + 1) * 20 < all.length && button('Next', `page:${a}:${p + 1}`),
      homeButton(),
    ].filter(Boolean)));
    return message(...components);
  }
  const f = items.find(item => item.id === value);
  if (kind !== 'episode' || !f) return home();
  const back = button('Back', `page:${a}:${p}`);
  let urls;
  try {
    urls = await createLinks(a, f.id, env);
  } catch {
    return message(text('Playback is not configured. Check the Worker URL and signing secret.'), row(back));
  }
  return message(
    text(`**${f.name}**\n${size(f.size)} · Links expire <t:${urls.exp}:R>`),
    { type: 12, items: [{ media: { url: urls.watch }, description: f.name.slice(0, 1024) }] },
    row(link('Watch', urls.watch), link('Download', urls.download), back),
  );
}

// A pre-upgrade message must clear legacy content when switching to Components V2.
function edit(i, data) {
  return i.message?.content ? { ...data, content: null } : data;
}

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);
  try {
    const key = createPublicKey({
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'),
        Buffer.from(process.env.DISCORD_PUBLIC_KEY, 'hex')]), format: 'der', type: 'spki',
    });
    const signed = Buffer.concat([Buffer.from(req.headers['x-signature-timestamp'] || ''), raw]);
    const signature = Buffer.from(req.headers['x-signature-ed25519'] || '', 'hex');
    if (!verify(null, signed, key, signature)) return res.status(401).end();
  } catch {
    return res.status(401).end();
  }
  const i = JSON.parse(raw);
  if (i.type === 1) return res.json({ type: 1 });
  const user = i.member?.user?.id || i.user?.id;
  const allowed = (process.env.ALLOWED_USER_IDS || '').split(',').map(x => x.trim()).filter(Boolean);
  if (!allowed.includes(user)) {
    return res.json({ type: 4, data: { content: 'Access denied.', flags: EPHEMERAL } });
  }
  if (i.type === 2) return res.json({ type: 4, data: { ...home(), flags: COMPONENTS_V2 | EPHEMERAL } });
  if (i.type !== 3) return res.status(400).end();
  if (i.data.custom_id === 'home') return res.json({ type: 7, data: edit(i, home()) });
  waitUntil(update(i).catch(() => console.error('Interaction update failed')));
  return res.json({ type: 6 });
}

export async function update(i) {
  let data;
  try {
    const id = i.data.custom_id;
    const value = i.data.values?.[0];
    const arc = Number(id === 'arc' ? value : id.split(':')[1]);
    data = await view(await library(arc), id, value);
  } catch {
    data = message(text('Catalog unavailable. Try again shortly.'), row(homeButton()));
  }
  const endpoint = `https://discord.com/api/v10/webhooks/${i.application_id}/${i.token}/messages/@original`;
  const patch = body => fetch(endpoint, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(12_000), body: JSON.stringify(edit(i, body)),
  });
  let response = await patch(data);
  // Some media URLs are rejected during validation. Keep the private controls usable.
  if (response.status === 400 && data.components.some(c => c.type === 12)) {
    response = await patch(message(...data.components.map(c => c.type === 12
      ? text('Discord could not show the player. Use Watch to open the video.') : c)));
  }
  if (!response.ok) console.error('Discord update failed', response.status);
}
