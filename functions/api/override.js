// Saves your choices, overriding the AI's: show a post as media or as text (`display`),
// and keep it in the library or hide it (`keep`). null puts a post back to the AI's choice.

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
  // The full list of Instagram posts in the library that aren't in your Instagram saves
  // (posts you only liked, say), worked out by comparing with your saved list: hidden, not deleted
  if (Array.isArray(body.not_saved)) {
    const ids = body.not_saved.map(String).filter((v) => /^ig:[\w-]{1,40}$/.test(v));
    await writeJSON(env.MEDIA, "data/not_saved.json", { ids, checked_at: Date.now() });
    return Response.json({ ok: true, count: ids.length });
  }

  const id = String(body.id || "");
  if (!/^(x|ig):[\w-]{1,40}$/.test(id)) return Response.json({ error: "Unknown post id" }, { status: 400 });

  if ("keep" in body) {
    const keep = await readJSON(env.MEDIA, "data/keep.json");
    if (body.keep === true || body.keep === false) keep[id] = body.keep;
    else delete keep[id];
    await writeJSON(env.MEDIA, "data/keep.json", keep);
    return Response.json({ ok: true, keep });
  }

  const overrides = await readJSON(env.MEDIA, "data/overrides.json");
  if (body.display === "media" || body.display === "content") overrides[id] = body.display;
  else delete overrides[id];
  await writeJSON(env.MEDIA, "data/overrides.json", overrides);
  return Response.json({ ok: true, overrides });
}
