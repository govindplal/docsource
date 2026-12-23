// Permanently removes posts: they vanish from the site at once, and the next sync deletes their
// media from R2, drops them from the library and never adds them again (even if the extension
// sends them). It doesn't touch your saves on Instagram or X.

import { ID } from "../../lib/ids.js";

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return Response.json({ error: "Send JSON" }, { status: 400 }); }
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
  if (!ids.length || ids.length > 20000 || !ids.every((id) => ID.test(id))) {
    return Response.json({ error: "Send the ids of the posts to delete" }, { status: 400 });
  }
  const obj = await env.MEDIA.get("data/deleted.json");
  const current = obj ? await obj.json().catch(() => ({})) : {};
  const all = [...new Set([...(current.ids || []), ...ids])];
  await env.MEDIA.put("data/deleted.json", JSON.stringify({ ids: all, updated_at: Date.now() }), {
    httpMetadata: { contentType: "application/json" },
  });
  return Response.json({ ok: true, deleted: ids.length });
}
