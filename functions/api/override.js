// Saves your choices, overriding the AI's, for one post (`id`) or many (`ids`):
// show as media or text (`display`), keep in the library or hide (`keep`), and put
// posts in a group of your own (`group`, a name). null puts a choice back to the AI's.

import { oneAtATime, readJSON, writeJSON } from "../../lib/actions.js";
import { ID } from "../../lib/ids.js";

export async function onRequestPost({ request, data: { env } }) {
  let body;
  try { body = await request.json(); } catch { return Response.json({ error: "Send JSON" }, { status: 400 }); }
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [String(body.id || "")];
  if (!ids.length || ids.length > 20000 || !ids.every((id) => ID.test(id))) {
    return Response.json({ error: "Unknown post id" }, { status: 400 });
  }
  return oneAtATime(env, () => save(env, ids, body));
}

async function save(env, ids, body) {
  const out = { ok: true };

  if ("keep" in body) {
    const keep = await readJSON(env.MEDIA, "data/keep.json", {});
    for (const id of ids) {
      if (body.keep === true || body.keep === false) keep[id] = body.keep;
      else delete keep[id];
    }
    await writeJSON(env.MEDIA, "data/keep.json", keep);
    out.keep = keep;
  }

  if ("group" in body) {
    const name = typeof body.group === "string" ? body.group.trim().replace(/\s+/g, " ").slice(0, 60) : "";
    const groups = await readJSON(env.MEDIA, "data/groups.json", {});
    for (const id of ids) {
      if (name) groups[id] = name;
      else delete groups[id];
    }
    await writeJSON(env.MEDIA, "data/groups.json", groups);
    out.groups = groups;
  }

  if ("display" in body) {
    const overrides = await readJSON(env.MEDIA, "data/overrides.json", {});
    for (const id of ids) {
      if (body.display === "media" || body.display === "content") overrides[id] = body.display;
      else delete overrides[id];
    }
    await writeJSON(env.MEDIA, "data/overrides.json", overrides);
    out.overrides = overrides;
  }
  return Response.json(out);
}
