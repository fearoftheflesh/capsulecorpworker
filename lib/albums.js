// The bot and Worker must agree on the ordered allowlist.
export const arcs = [
  { name: 'Saiyan Arc', min: 1, max: 16, album: 'tynRWbzv' },
  { name: 'Freeza Saga', min: 17, max: 50, album: 'kZa2ubdt' },
  { name: 'Cell Arc', min: 51, max: 87, album: '3eBRphp6' },
  { name: 'Buu Arc', min: 88, max: 128, album: 'U4avfvjr' },
];

export function catalog(files) {
  return files.flatMap(f => {
    const name = f.name || '';
    const match = name.match(/(?:Recut\s*[-–]\s*|^)(\d{1,3}(?:\.\d+)?)\b/i);
    // The live 026.5 filename is missing the closing bracket after V3.
    const v3 = name.includes('[V3]') || name.endsWith('026.5 [V3[Pixeldrain].mp4');
    if (!f.id || !match || !v3 || !/\.mp4$/i.test(name) || f.can_download === false) return [];
    return [{ ...f, ep: Number(match[1]) }];
  }).sort((a, b) => a.ep - b.ep || a.name.localeCompare(b.name));
}

export function inArc(files, index) {
  const { min, max } = arcs[index];
  return files.filter(f => f.ep >= min && f.ep < max + 1);
}

// Each runtime has its own cache. Only the Worker receives a Pixeldrain key.
export function createLibrary(ttl) {
  const cache = new Map();
  return async function library(index, authorization) {
    const arc = arcs[index];
    if (!arc) throw Error('Invalid arc');
    const cached = cache.get(index);
    if (cached && cached.until > Date.now()) return cached.files;

    const response = await fetch('https://pixeldrain.com/api/list/' + arc.album, {
      headers: authorization ? { Authorization: authorization } : {},
      signal: AbortSignal.timeout(8000), redirect: 'manual',
    });
    if (!response.ok) throw Error('Album unavailable');
    const data = await response.json();
    if (data.id !== arc.album || !Array.isArray(data.files)) throw Error('Invalid album');
    const files = inArc(catalog(data.files), index);
    cache.set(index, { files, until: Date.now() + ttl });
    return files;
  };
}
