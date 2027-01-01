// The sync's door to the search index: embeddings from Workers AI, words into D1, vectors into
// Vectorize. Only the sync can use it (see lib/sync-key.js). Everything heavy happens in the sync;
// each call here is a few small reads and writes, to stay inside the free plan's CPU time.

import { refuseUnlessSync, usedUp } from "../../lib/sync-key.js";
import { logActivity, oneAtATime, run } from "../../lib/actions.js";
import { syncSoon } from "../../lib/github.js";
import { night } from "../../lib/doing.js";
import { think } from "../../lib/memory.js";
import { ring } from "../../lib/push.js";
import { about, forget, near, words } from "../../lib/search-index.js";

const EMBED_MODEL = "@cf/google/embeddinggemma-2";
const FULL_DIMS = 768; // the sync keeps these in R2 and puts the first 256 into Vectorize

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestPost({ request, data: { env } }) {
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
      case "words": return json({ success: true, ...(await words(env, body.posts)) });
      case "about": return json({ success: true, ...(await about(env, body.posts)) });
      case "near": return json({ success: true, ...(await near(env, body.rows)) });
      case "sync": return json({ success: true, ...(await syncSoon(env)) }); // the clock: on Modal (cloud/brain.py), or lib/clock.js
      // The clock too. A failure is an answer, or it would be asked again at once
      case "think": return json({ success: true, ...(env.AI ? await tick(env).catch((e) => ({ reason: String(e?.message || e).slice(0, 200) })) : {}) });
      case "forget": return json({ success: true, ...(await forget(env, body.ids, body.vectors)) });
      case "vectors": return await vectors(env, body.upsert, body.delete);
      // A rule the AI learned, done to a new post the sync found matching it
      case "apply": return json({ success: true, ...(await oneAtATime(env, () =>
        run(env, body.post, body.actions, `rule:${String(body.rule || "").slice(0, 40)}`))) });
      // Posts the AI kept as text, for What was done: one line each, or one for many
      case "texts": {
        const events = (Array.isArray(body.events) ? body.events : []).slice(0, 20).map((e) => ({ by: "sync", post: String(e?.post || "").slice(0, 200),
          title: String(e?.title || "").slice(0, 120), did: String(e?.did || "").slice(0, 200), texts: Math.max(1, Number(e?.texts) || 1) }));
        if (events.length) await oneAtATime(env, () => logActivity(env, ...events));
        return json({ success: true, logged: events.length });
      }
      default: return json({ error: "Unknown op" }, 400);
    }
  } catch (e) {
    const message = String(e?.message || e).slice(0, 500);
    return json({ success: false, error: message, ...(usedUp(message) ? { code: 4006 } : {}) },
      usedUp(message) || /429|rate limit/i.test(message) ? 429 : 502);
  }
}

// What the clock is for, a step each time: what it was told first, then what you're working on, once a day
async function tick(env) {
  await ring(env).catch(() => {}); // the phone, on a Monday or when the sync has stopped
  const thought = await think(env, { quiet: true });
  return thought.more || thought.reason ? thought : night(env);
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
