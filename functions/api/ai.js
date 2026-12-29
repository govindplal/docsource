// Results from the "Sort on this computer" page. Each one waits in R2 at ai/<id>.json
// until the next sync merges it into the library and moves it to ai-done/.

import { ID } from "../../lib/ids.js";

const MAX_BYTES = 300_000;

const keyFor = (id) => `ai/${id.replace(":", "_")}.json`;

// GET: ids that already have a result waiting, so a second tab or a reload skips them
export async function onRequestGet({ data: { env } }) {
  const pending = [];
  let cursor;
  do {
    const page = await env.MEDIA.list({ prefix: "ai/", delimiter: "/", cursor, limit: 1000 });
    for (const obj of page.objects) {
      const m = obj.key.match(/^ai\/([a-z]+)_(.+)\.json$/);
      if (m) pending.push(`${m[1]}:${m[2]}`);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && pending.length < 50_000);
  return Response.json({ pending }, { headers: { "cache-control": "no-store" } });
}

// POST {id, ai}: keep one post's result
export async function onRequestPost({ request, data: { env } }) {
  const text = await request.text();
  if (text.length > MAX_BYTES) return Response.json({ error: "Result is too large" }, { status: 413 });
  let body;
  try { body = JSON.parse(text); } catch { return Response.json({ error: "Send JSON" }, { status: 400 }); }
  const ai = body?.ai;
  if (!ID.test(String(body?.id)) || !ai || typeof ai !== "object" || !["media", "content"].includes(ai.display)) {
    return Response.json({ error: "Needs an id and an AI result with display set to media or content" }, { status: 400 });
  }
  await env.MEDIA.put(keyFor(body.id), JSON.stringify({ id: body.id, ai, saved_at: Date.now() }), {
    httpMetadata: { contentType: "application/json" },
  });
  return Response.json({ ok: true });
}
