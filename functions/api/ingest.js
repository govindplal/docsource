// Where the Drive script (site/drive-sync.gs) sends documents, with a token that can only do this.
//   GET    the versions already here: { docs: { fileId: version } }, and the ids sent but not read yet
//          { waiting }, so only new and changed files are sent
//   POST   a form: meta (JSON: id, title, url, path, type, name, mime, version, created_at, modified_at) and file

import { verify } from "../../lib/agents.js";
import { MAX_FILE, extOf, sendRecord } from "../../lib/docs.js";
import { readJSON } from "../../lib/actions.js";
import { syncSoon } from "../../lib/github.js";
import { forward } from "../../lib/cloud.js";
import { libraryOf } from "../../lib/people.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequest({ request, data: { env: site }, waitUntil }) {
  const conn = await verify(request, site, (p) => waitUntil(p));
  const env = conn && (await libraryOf(site, conn.who));
  if (!env || !conn.scopes.includes("docs")) return json({ error: "This token can't send documents" }, 401);
  if (env.REMOTE) return forward(request, env, conn);
  if (request.method === "GET") {
    const [source, inbox] = await Promise.all([readJSON(env.MEDIA, "data/sources/gd.json", { docs: {} }), env.MEDIA.list({ prefix: "docs-inbox/gd_", limit: 1000 })]);
    return json({ docs: source.docs || {}, waiting: inbox.objects.map((o) => o.key.slice("docs-inbox/gd_".length).split(".")[0]) });
  }
  if (request.method !== "POST") return json({ error: "Send GET or POST" }, 405);

  let form, meta;
  try { form = await request.formData(); meta = JSON.parse(String(form.get("meta"))); } catch { return json({ error: "Send a form with meta and file" }, 400); }
  const file = form.get("file");
  if (!/^gd:[\w-]{10,80}$/.test(String(meta?.id))) return json({ error: "Unknown document id" }, 400);
  if (!file || typeof file === "string" || !file.size) return json({ error: "The file is missing" }, 400);
  if (file.size > MAX_FILE) return json({ error: "Over 25 MB" }, 413);
  const name = String(meta.name || file.name || "").slice(0, 200);
  const ext = extOf(name);
  if (!ext) return json({ error: "This kind of file can't be read" }, 415);
  const text = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const when = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : undefined);
  const key = `docs-files/${meta.id.replace(":", "_")}.${Date.now()}.${ext}`;
  await env.MEDIA.put(key, file.stream(), { httpMetadata: { contentType: file.type || "application/octet-stream" } });
  await sendRecord(env, {
    id: meta.id, title: text(meta.title, 200), url: /^https:\/\/(docs|drive)\.google\.com\//.test(meta.url) ? text(meta.url, 500) : "", path: text(meta.path, 200),
    type: text(meta.type, 40), name, mime: text(meta.mime, 120), version: text(meta.version, 60), created_at: when(meta.created_at), modified_at: when(meta.modified_at), file: key,
  });
  waitUntil(syncSoon(env, 0).catch(() => {})); // so it's in the library in minutes
  return json({ ok: true });
}
