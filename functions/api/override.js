// Saves your choice to show a post as media or as text, overriding the AI.

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return Response.json({ error: "Send JSON" }, { status: 400 }); }
  const id = String(body.id || "");
  if (!/^(x|ig):[\w-]{1,40}$/.test(id)) return Response.json({ error: "Unknown post id" }, { status: 400 });

  const obj = await env.MEDIA.get("data/overrides.json");
  const overrides = obj ? await obj.json().catch(() => ({})) : {};
  if (body.display === "media" || body.display === "content") overrides[id] = body.display;
  else delete overrides[id];

  await env.MEDIA.put("data/overrides.json", JSON.stringify(overrides), {
    httpMetadata: { contentType: "application/json" },
  });
  return Response.json({ ok: true, overrides });
}
