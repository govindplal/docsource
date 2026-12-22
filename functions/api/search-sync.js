// The sync's door to the search index: embeddings from Workers AI, words into D1, vectors into
// Vectorize. Only the sync can use it (see lib/sync-key.js). Everything heavy happens in the sync;
// each call here is a few small reads and writes, to stay inside the free plan's CPU time.

import { refuseUnlessSync, usedUp } from "../../lib/sync-key.js";
import { run } from "../../lib/actions.js";

const EMBED_MODEL = "@cf/google/embeddinggemma-2";
const FULL_DIMS = 768; // the sync keeps these in R2 and puts the first 256 into Vectorize
const MAX_PASSAGES = 900; // per post: passage rowids are seq * 1000 + n

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestPost({ request, env }) {
  const refused = await refuseUnlessSync(request, env);
  if (refused) return refused;
  let body;
  try { body = await request.json(); } catch { return json({ error: "Send JSON" }, 400); }

  try {
    switch (body?.op) {
      case "status": return json({
        success: true, db: !!env.DB, vectors: !!env.VECTORS, ai: !!env.AI,
        index: env.VECTORS ? await env.VECTORS.describe() : null,
      });
      case "embed": return await embed(env, body.inputs);
      case "words": return await words(env, body.posts);
      case "about": return await about(env, body.posts);
      case "forget": return await forget(env, body.ids, body.vectors);
      case "vectors": return await vectors(env, body.upsert, body.delete);
      // A rule the AI learned, done to a new post the sync found matching it
      case "apply": return json({ success: true, ...(await run(env, body.post, body.actions, `rule:${String(body.rule || "").slice(0, 40)}`)) });
      default: return json({ error: "Unknown op" }, 400);
    }
  } catch (e) {
    const message = String(e?.message || e).slice(0, 500);
    return json({ success: false, error: message, ...(usedUp(message) ? { code: 4006 } : {}) },
      usedUp(message) || /429|rate limit/i.test(message) ? 429 : 502);
  }
}

// One embedding per input: {text} or {image: base64 JPEG}. Returned as base64 float32 (768)
async function embed(env, inputs) {
  if (!env.AI) return json({ error: "The site has no AI binding" }, 500);
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 16) return json({ error: "Send 1 to 16 inputs" }, 400);
  const messages = inputs.map((inp) => inp?.image
    ? [{ role: "user", content: [{ type: "image_url", image_url: { url: `data:image/jpeg;base64,${inp.image}` } }] }]
    : [{ role: "user", content: String(inp?.text || "none").slice(0, 30000) }]);
  const res = await env.AI.run(EMBED_MODEL, { messages, dimensions: FULL_DIMS, encoding_format: "base64" });
  const data = (res?.data || []).map((d) => d.embedding);
  if (data.length !== inputs.length) return json({ error: `Expected ${inputs.length} embeddings, got ${data.length}` }, 502);
  return json({ success: true, data });
}

// Replace each post's passages: [[kind, media, start, text], ...]
// Old passages are deleted one rowid at a time: D1 counts a rowid range on the full-text table as
// reading everything from the start of the range on, which used up the free plan's daily reads.
async function words(env, posts) {
  if (!env.DB) return json({ error: "The site has no D1 binding" }, 500);
  if (!Array.isArray(posts) || posts.length > 50) return json({ error: "Send up to 50 posts" }, 400);
  if (!posts.length) return json({ success: true, posts: 0 });
  const now = Math.floor(Date.now() / 1000);
  const find = env.DB.prepare("SELECT passages FROM posts WHERE id = ?1");
  const before = await env.DB.batch(posts.map((p) => find.bind(String(p.id))));
  const upsert = env.DB.prepare(
    "INSERT INTO posts (id, platform, passages, updated) VALUES (?1, ?2, ?3, ?4) " +
    "ON CONFLICT(id) DO UPDATE SET platform = excluded.platform, passages = excluded.passages, updated = excluded.updated RETURNING seq");
  const rows = await env.DB.batch(posts.map((p) =>
    upsert.bind(String(p.id), p.platform || null, Math.min((p.passages || []).length, MAX_PASSAGES), now)));
  const remove = env.DB.prepare("DELETE FROM passages WHERE rowid = ?1");
  const insert = env.DB.prepare("INSERT INTO passages (rowid, post_id, kind, media, start, text) VALUES (?1, ?2, ?3, ?4, ?5, ?6)");
  const statements = [];
  posts.forEach((p, k) => {
    const base = rows[k].results[0].seq * 1000;
    // A few past the recorded count too, in case an earlier write stopped halfway (deleting a
    // rowid that isn't there costs nothing)
    const fresh = Math.min((p.passages || []).length, MAX_PASSAGES);
    const old = Math.min(Math.max(before[k].results[0]?.passages || 0, fresh) + (before[k].results[0] ? 8 : 0), MAX_PASSAGES);
    for (let n = 0; n < old; n++) statements.push(remove.bind(base + n));
    (p.passages || []).slice(0, MAX_PASSAGES).forEach(([kind, media, start, text], n) => {
      statements.push(insert.bind(base + n, String(p.id), String(kind), String(media || ""),
        typeof start === "number" ? start : null, String(text || "").slice(0, 20000)));
    });
  });
  for (let i = 0; i < statements.length; i += 400) await env.DB.batch(statements.slice(i, i + 400));
  return json({ success: true, posts: posts.length });
}

// Each post's short description, which search reranks its top results with
async function about(env, posts) {
  if (!env.DB) return json({ error: "The site has no D1 binding" }, 500);
  if (!Array.isArray(posts) || posts.length > 200) return json({ error: "Send up to 200 posts" }, 400);
  if (!posts.length) return json({ success: true, posts: 0 });
  const upsert = env.DB.prepare(
    "INSERT INTO posts (id, about) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET about = excluded.about");
  await env.DB.batch(posts.map((p) => upsert.bind(String(p.id), String(p.about || "").slice(0, 1500))));
  return json({ success: true, posts: posts.length });
}

// Posts deleted on the site: their words and vectors go
async function forget(env, ids, vectorIds) {
  if (!Array.isArray(ids) || ids.length > 200) return json({ error: "Send up to 200 ids" }, 400);
  if (env.DB && ids.length) {
    const find = env.DB.prepare("SELECT seq, passages FROM posts WHERE id = ?1");
    const found = await env.DB.batch(ids.map((id) => find.bind(String(id))));
    const remove = env.DB.prepare("DELETE FROM passages WHERE rowid = ?1");
    const statements = [];
    found.forEach((r, k) => {
      const row = r.results[0];
      if (!row) return;
      for (let n = 0; n < Math.min(row.passages || 0, MAX_PASSAGES); n++) statements.push(remove.bind(row.seq * 1000 + n));
      statements.push(env.DB.prepare("DELETE FROM posts WHERE id = ?1").bind(String(ids[k])));
    });
    for (let i = 0; i < statements.length; i += 400) await env.DB.batch(statements.slice(i, i + 400));
  }
  if (env.VECTORS && Array.isArray(vectorIds) && vectorIds.length) {
    for (let i = 0; i < vectorIds.length; i += 500) await env.VECTORS.deleteByIds(vectorIds.slice(i, i + 500));
  }
  return json({ success: true });
}

async function vectors(env, upsert, remove) {
  if (!env.VECTORS) return json({ error: "The site has no Vectorize binding" }, 500);
  const up = Array.isArray(upsert) ? upsert : [];
  const del = Array.isArray(remove) ? remove : [];
  if (up.length > 500) return json({ error: "Send up to 500 vectors" }, 400);
  if (del.length) for (let i = 0; i < del.length; i += 500) await env.VECTORS.deleteByIds(del.slice(i, i + 500));
  if (up.length) {
    await env.VECTORS.upsert(up.map((v) => ({
      id: String(v.id).slice(0, 64), values: v.values, ...(v.namespace ? { namespace: String(v.namespace) } : {}),
    })));
  }
  return json({ success: true, upserted: up.length, deleted: del.length });
}
