// Permanently removes posts: they vanish from the site at once, and the next sync deletes their
// media from R2, drops them from the library and never adds them again (even if the extension
// sends them). It doesn't touch your saves on Instagram or X.

import { oneAtATime, readJSON, writeJSON } from "../../lib/actions.js";
import { ID } from "../../lib/ids.js";

export async function onRequestPost({ request, data: { env } }) {
  let body;
  try { body = await request.json(); } catch { return Response.json({ error: "Send JSON" }, { status: 400 }); }
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
  if (!ids.length || ids.length > 20000 || !ids.every((id) => ID.test(id))) {
    return Response.json({ error: "Send the ids of the posts to delete" }, { status: 400 });
  }
  await oneAtATime(env, async () => {
    const deleted = await readJSON(env.MEDIA, "data/deleted.json", {});
    await writeJSON(env.MEDIA, "data/deleted.json", { ...deleted, ids: [...new Set([...(deleted.ids || []), ...ids])], updated_at: Date.now() });
  });
  return Response.json({ ok: true, deleted: ids.length });
}
