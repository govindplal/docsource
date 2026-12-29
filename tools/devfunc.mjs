// Runs the site locally with the real Pages Functions: node tools/devfunc.mjs <store folder> [port]
// The store folder is a LOCAL_STORE (data/index.json, media/…), standing in for the R2 bucket. The AI is a
// stand-in that plans simple instructions, so the "Tell the AI" panel can be tried without Workers AI.
// No password locally. The site's search answers with nothing; agents (/mcp, with a token from Agents and
// sources) search what was saved since it started, in a stand-in for D1.
import { createServer } from "node:http";
import { promises as fs, createReadStream } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FakeD1 } from "../tests/js/faked1.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STORE = path.resolve(process.argv[2] || "store");
const PORT = Number(process.argv[3] || 8790);
const TYPES = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json", jpg: "image/jpeg", png: "image/png", mp4: "video/mp4", svg: "image/svg+xml", webp: "image/webp" };

// An R2 bucket over a folder: just enough of the API the Functions use
class FolderBucket {
  file(key) {
    const p = path.resolve(STORE, key);
    if (!p.startsWith(STORE + path.sep)) throw new Error("bad key");
    return p;
  }
  async get(key, opts = {}) {
    let stat;
    try { stat = await fs.stat(this.file(key)); } catch { return null; }
    if (!stat.isFile()) return null;
    const p = this.file(key);
    let range = null, start = 0, end = stat.size - 1;
    const h = opts.range?.get?.("range");
    const m = h && h.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      start = m[1] ? Number(m[1]) : stat.size - Number(m[2]);
      end = m[1] && m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
      range = { offset: start, length: end - start + 1 };
    }
    const ext = key.split(".").pop();
    const read = () => fs.readFile(p);
    return {
      key, size: stat.size, range, uploaded: stat.mtime, httpEtag: `"${stat.mtimeMs}"`, httpMetadata: { contentType: TYPES[ext] },
      body: ReadableStreamFrom(p, start, end),
      writeHttpMetadata(headers) { if (TYPES[ext]) headers.set("content-type", TYPES[ext]); },
      json: async () => JSON.parse(await read()), text: async () => String(await read()),
      arrayBuffer: async () => (await read()).buffer,
    };
  }
  async put(key, value, opts = {}) {
    const p = this.file(key);
    if (opts.onlyIf?.get?.("if-none-match") === "*" && (await this.get(key))) return null;
    await fs.mkdir(path.dirname(p), { recursive: true });
    if (value instanceof ReadableStream) value = Buffer.from(await new Response(value).arrayBuffer());
    else if (value instanceof ArrayBuffer) value = Buffer.from(value);
    await fs.writeFile(p, value);
    return { key };
  }
  async delete(keys) { for (const k of [].concat(keys)) await fs.rm(this.file(k), { force: true }); }
  async head(key) { return this.get(key); }
  async list({ prefix = "", limit = 1000 } = {}) {
    const out = [];
    const walk = async (dir) => {
      let names = [];
      try { names = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const n of names) {
        const full = path.join(dir, n.name);
        if (n.isDirectory()) await walk(full);
        else out.push({ key: path.relative(STORE, full).split(path.sep).join("/") });
      }
    };
    await walk(path.join(STORE, prefix.split("/").slice(0, -1).join("/")));
    const objects = out.filter((o) => o.key.startsWith(prefix)).sort((a, b) => a.key.localeCompare(b.key)).slice(0, limit);
    return { objects, truncated: false, delimitedPrefixes: [] };
  }
}

function ReadableStreamFrom(p, start, end) {
  const s = createReadStream(p, { start, end });
  return new ReadableStream({
    start(c) { s.on("data", (d) => c.enqueue(new Uint8Array(d))); s.on("end", () => c.close()); s.on("error", (e) => c.error(e)); },
    cancel() { s.destroy(); },
  });
}

// A stand-in for Gemma: reads the instruction for a few common asks
const AI = {
  async run(model, input) {
    const say = String(input.messages?.at(-1)?.content || "").split("What they said:").pop().toLowerCase();
    const actions = [];
    const list = say.match(/(?:to|into) (?:the |my )?(?:list of )?([a-z ]*(?:visit|try|watch|read|buy)[a-z ]*?)(?: and| with|,|$)/);
    if (list) actions.push({ type: "list", list: list[1].replace(/^(places|things) i want to/, (m) => m).trim().replace(/^\w/, (c) => c.toUpperCase()), photos: /photo|picture|image/.test(say) ? "pictures" : "none", title: "", note: "", place: "" });
    const tag = say.match(/tag (?:it |this )?(?:as )?([a-z ,]+)/);
    if (tag) actions.push({ type: "tag", add: tag[1].split(/,| and /).map((t) => t.trim()).filter(Boolean), remove: [] });
    if (/remove the post|delete|bin it|get rid/.test(say)) actions.push({ type: "bin" });
    if (/\bhide\b/.test(say)) actions.push({ type: "hide" });
    const full = (a) => ({ list: "", title: "", note: "", place: "", photos: "none", add: [], remove: [], name: "", as: "", ...a });
    const rule = /like this|from now on|always|next time|list/.test(say) && actions.length;
    const plan = {
      understood: actions.length > 0,
      reply: actions.length ? "Here's what I'll do" : "I can't do that with the actions I have",
      actions: actions.map(full),
      rule: { make: !!rule, name: list ? list[1] : "Like this", categories: rule && list ? ["Places to visit"] : [], condition: rule ? "posts about a place to travel to" : "", check: rule && list ? "category" : "ai" },
    };
    return { choices: [{ message: { content: JSON.stringify(plan) } }] };
  },
};

const env = { MEDIA: new FolderBucket(), AI, DB: new FakeD1(), SITE_PASSWORD: "local" };

// FAKE_MODAL=1: a stand-in for the Modal endpoint (cloud/brain.py), answering after a few seconds
const calls = new Map();
if (process.env.FAKE_MODAL) await env.MEDIA.put("config/modal.json", JSON.stringify({ url: `http://localhost:${PORT}/fake-modal` }));
async function fakeModal(url, request) {
  const path = url.pathname.replace("/fake-modal", "");
  if (path === "/warm") return Response.json({ ok: true });
  if (path === "/plan") {
    const body = await request.json();
    const id = `fc-${Math.random().toString(36).slice(2, 14).toUpperCase()}`;
    calls.set(id, { at: Date.now(), text: (await AI.run("", { messages: body.messages })).choices[0].message.content });
    return Response.json({ call: id });
  }
  if (path === "/result") {
    const c = calls.get(url.searchParams.get("call"));
    return Response.json(!c ? { done: true, error: "unknown call" } : Date.now() - c.at < 4000 ? { done: false } : { done: true, text: c.text });
  }
  return new Response("Not found", { status: 404 });
}
const routes = new Map();
async function handler(rel) {
  if (!routes.has(rel)) routes.set(rel, import(pathToFileURL(path.join(ROOT, "functions", rel)).href));
  return routes.get(rel);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request(url, { method: req.method, headers: req.headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : body, duplex: "half" });
    let response;
    if (url.pathname.startsWith("/fake-modal/")) {
      response = await fakeModal(url, request);
    } else if (url.pathname.startsWith("/api/")) {
      const name = url.pathname.slice(5).replace(/[^a-z-]/g, "");
      if (name === "search") response = Response.json({ results: [], note: "no search locally" });
      else {
        const mod = await handler(`api/${name}.js`).catch(() => null);
        const fn = mod && (mod.onRequest || (req.method === "POST" ? mod.onRequestPost : mod.onRequestGet));
        response = fn ? await fn({ request, data: { env }, params: {}, waitUntil: () => {} }) : new Response("Not found", { status: 404 });
      }
    } else if (url.pathname === "/mcp" || url.pathname.startsWith("/oauth/")) {
      const mod = await handler(`${url.pathname.slice(1).replace(/[^a-z/]/g, "")}.js`);
      const fn = mod.onRequest || (req.method === "POST" ? mod.onRequestPost : mod.onRequestGet);
      response = await fn({ request, data: { env }, params: {}, waitUntil: () => {} });
    } else if (url.pathname.startsWith("/media/")) {
      const mod = await handler("media/[[path]].js");
      response = await mod.onRequestGet({ request, data: { env }, params: { path: url.pathname.slice(7).split("/") } });
    } else {
      const file = path.join(ROOT, "site", url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, ""));
      if (!file.startsWith(path.join(ROOT, "site"))) throw new Error("bad path");
      try {
        response = new Response(await fs.readFile(file), { headers: { "content-type": TYPES[file.split(".").pop()] || "application/octet-stream" } });
      } catch { response = new Response("Not found", { status: 404 }); }
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) for await (const c of response.body) res.write(c);
    res.end();
  } catch (e) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(String(e?.stack || e));
  }
}).listen(PORT, () => console.log(`docsource on http://localhost:${PORT} (store: ${STORE})`));
