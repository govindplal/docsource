// Saves your choices, overriding the AI's, for one post (`id`) or many (`ids`):
// show as media or text (`display`, one post), keep in the library or hide (`keep`), and put
// posts in a group of your own (`group`, a name). null puts a choice back to the AI's.

import { ID } from "../../lib/ids.js";

async function readJSON(bucket, key) {
  const obj = await bucket.get(key);
  return obj ? await obj.json().catch(() => ({})) : {};
}

async function writeJSON(bucket, key, data) {
  await bucket.put(key, JSON.stringify(data), { httpMetadata: { contentType: "application/json" } });
}

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return Response.json({ error: "Send JSON" }, { status: 400 }); }
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [String(body.id || "")];
  if (!ids.length || ids.length > 20000 || !ids.every((id) => ID.test(id))) {
    return Response.json({ error: "Unknown post id" }, { status: 400 });
  }
  const out = { ok: true };

  if ("keep" in body) {
    const keep = await readJSON(env.MEDIA, "data/keep.json");
    for (const id of ids) {
      if (body.keep === true || body.keep === false) keep[id] = body.keep;
      else delete keep[id];
    }
    await writeJSON(env.MEDIA, "data/keep.json", keep);
    out.keep = keep;
  }

  if ("group" in body) {
    const name = typeof body.group === "string" ? body.group.trim().replace(/\s+/g, " ").slice(0, 60) : "";
    const groups = await readJSON(env.MEDIA, "data/groups.json");
    for (const id of ids) {
      if (name) groups[id] = name;
      else delete groups[id];
    }
    await writeJSON(env.MEDIA, "data/groups.json", groups);
    out.groups = groups;
  }

  if ("display" in body) {
    const overrides = await readJSON(env.MEDIA, "data/overrides.json");
    if (body.display === "media" || body.display === "content") overrides[ids[0]] = body.display;
    else delete overrides[ids[0]];
    await writeJSON(env.MEDIA, "data/overrides.json", overrides);
    out.overrides = overrides;
  }
  return Response.json(out);
}
