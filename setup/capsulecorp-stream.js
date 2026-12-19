var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// lib/albums.js
var arcs = [
  { name: "Saiyan Arc", min: 1, max: 16, album: "tynRWbzv" },
  { name: "Freeza Saga", min: 17, max: 50, album: "kZa2ubdt" },
  { name: "Cell Arc", min: 51, max: 87, album: "3eBRphp6" },
  { name: "Buu Arc", min: 88, max: 128, album: "U4avfvjr" }
];
function catalog(files) {
  return files.flatMap((f) => {
    const name = f.name || "";
    const match = name.match(/(?:Recut\s*[-–]\s*|^)(\d{1,3}(?:\.\d+)?)\b/i);
    const v3 = name.includes("[V3]") || name.endsWith("026.5 [V3[Pixeldrain].mp4");
    if (!f.id || !match || !v3 || !/\.mp4$/i.test(name) || f.can_download === false) return [];
    return [{ ...f, ep: Number(match[1]) }];
  }).sort((a, b) => a.ep - b.ep || a.name.localeCompare(b.name));
}
__name(catalog, "catalog");
function inArc(files, index) {
  const { min, max } = arcs[index];
  return files.filter((f) => f.ep >= min && f.ep < max + 1);
}
__name(inArc, "inArc");
function createLibrary(ttl) {
  const cache = /* @__PURE__ */ new Map();
  return /* @__PURE__ */ __name(async function library2(index, authorization) {
    const arc = arcs[index];
    if (!arc) throw Error("Invalid arc");
    const cached = cache.get(index);
    if (cached && cached.until > Date.now()) return cached.files;
    const response = await fetch("https://pixeldrain.com/api/list/" + arc.album, {
      headers: authorization ? { Authorization: authorization } : {},
      signal: AbortSignal.timeout(8e3),
      redirect: "manual"
    });
    if (!response.ok) throw Error("Album unavailable");
    const data = await response.json();
    if (data.id !== arc.album || !Array.isArray(data.files)) throw Error("Invalid album");
    const files = inArc(catalog(data.files), index);
    cache.set(index, { files, until: Date.now() + ttl });
    return files;
  }, "library");
}
__name(createLibrary, "createLibrary");

// lib/links.js
var encoder = new TextEncoder();
var lifetime = 3 * 60 * 60;
var nowSeconds = /* @__PURE__ */ __name(() => Math.floor(Date.now() / 1e3), "nowSeconds");
async function signingKey(secret) {
  if (!secret || secret.trim().length < 32) throw Error("Missing or short signing secret");
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}
__name(signingKey, "signingKey");
function payload(index, path, exp) {
  return encoder.encode(["v1", arcs[index].album, path, exp].join("\n"));
}
__name(payload, "payload");
async function verifyLink(url, secret, now = nowSeconds()) {
  const path = url.pathname;
  const watch = path.match(/^\/watch\/([A-Za-z0-9_-]{1,64})\.mp4$/);
  const download = path.match(/^\/download\/([A-Za-z0-9_-]{1,64})$/);
  if (!(watch || download) || url.searchParams.size !== 2) return null;
  const exp = url.searchParams.get("exp");
  const token = url.searchParams.get("sig")?.match(/^(\d)\.([a-f0-9]{64})$/);
  if (!token || !/^\d{10}$/.test(exp) || +exp <= now || +exp > now + lifetime + 60) return null;
  const index = Number(token[1]);
  if (!arcs[index]) return null;
  const signature = Uint8Array.from(token[2].match(/../g), (byte) => parseInt(byte, 16));
  const ok = await crypto.subtle.verify("HMAC", await signingKey(secret), signature, payload(index, path, exp));
  return ok ? { index, id: (watch || download)[1], download: !!download } : null;
}
__name(verifyLink, "verifyLink");

// worker/index.js
var library = createLibrary(6e4);
var baseHeaders = {
  "Cache-Control": "private, no-store, no-transform",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range, Content-Disposition"
};
function fail(status, headers = {}) {
  return new Response(null, { status, headers: { ...baseHeaders, ...headers } });
}
__name(fail, "fail");
function unsatisfiable(file) {
  return fail(416, { "Content-Range": "bytes */" + file.size, "Accept-Ranges": "bytes" });
}
__name(unsatisfiable, "unsatisfiable");
async function deliver(request, file, download, authorization) {
  const headers = new Headers({ Authorization: authorization, "Accept-Encoding": "identity" });
  const range = request.headers.get("Range");
  if (range !== null) {
    if (!/^bytes=(?:\d+-\d*|-\d+)$/i.test(range)) return unsatisfiable(file);
    headers.set("Range", range);
  }
  const ifRange = request.headers.get("If-Range");
  if (range && ifRange) headers.set("If-Range", ifRange);
  const upstream = await fetch("https://pixeldrain.com/api/file/" + file.id, {
    method: request.method,
    headers,
    redirect: "manual"
  });
  const type = upstream.headers.get("Content-Type")?.split(";")[0].toLowerCase();
  const partial = upstream.status === 206;
  const contentRange = upstream.headers.get("Content-Range");
  if (![200, 206].includes(upstream.status) || !["video/mp4", "application/octet-stream"].includes(type) || partial && !/^bytes \d+-\d+\/\d+$/.test(contentRange)) {
    await upstream.body?.cancel();
    if (upstream.status === 416) return unsatisfiable(file);
    if ([404, 410, 429].includes(upstream.status)) return fail(upstream.status);
    return fail(502);
  }
  const filename = file.name.replace(/[^a-zA-Z0-9 ._()[\]-]/g, "_");
  const out = new Headers(baseHeaders);
  out.set("Content-Type", "video/mp4");
  out.set("Accept-Ranges", "bytes");
  out.set("Content-Disposition", (download ? "attachment" : "inline") + '; filename="' + filename + '"');
  if (partial) out.set("Content-Range", contentRange);
  for (const key of ["Content-Length", "ETag", "Last-Modified"]) {
    if (upstream.headers.has(key)) out.set(key, upstream.headers.get(key));
  }
  return new Response(request.method === "HEAD" ? null : upstream.body, { status: upstream.status, headers: out });
}
__name(deliver, "deliver");
var index_default = {
  async fetch(request, env) {
    if (!["GET", "HEAD"].includes(request.method)) return fail(405, { Allow: "GET, HEAD" });
    if (!env.PIXELDRAIN_API_KEY || !env.STREAM_SIGNING_SECRET) return fail(503);
    try {
      const link = await verifyLink(new URL(request.url), env.STREAM_SIGNING_SECRET);
      if (!link) return fail(403);
      const authorization = "Basic " + btoa(":" + env.PIXELDRAIN_API_KEY);
      const files = await library(link.index, authorization);
      const file = files.find((f) => f.id === link.id);
      if (!file) return fail(404);
      return await deliver(request, file, link.download, authorization);
    } catch {
      return fail(502);
    }
  }
};
export {
  index_default as default
};
