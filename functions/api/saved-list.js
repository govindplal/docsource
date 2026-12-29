// The extension's full list of what's saved on X or Instagram, sent after "All saves" finishes.
// The sync compares it with the library and hides posts that aren't saved (liked ones, say).

export async function onRequestPost({ request, data: { env } }) {
  const text = await request.text();
  if (text.length > 2_000_000) return Response.json({ error: "List is too large" }, { status: 413 });
  let body;
  try { body = JSON.parse(text); } catch { return Response.json({ error: "Send JSON" }, { status: 400 }); }
  const platform = body?.platform;
  if (!["x", "ig"].includes(platform) || !Array.isArray(body.ids)) {
    return Response.json({ error: "Needs platform (x or ig) and ids" }, { status: 400 });
  }
  const pattern = platform === "x" ? /^\d{1,25}$/ : /^[\w-]{5,40}$/;
  const ids = [...new Set(body.ids.map(String).filter((id) => pattern.test(id)))];
  await env.MEDIA.put(`data/saved_list_${platform}.json`, JSON.stringify({ ids, at: Math.floor(Date.now() / 1000) }), {
    httpMetadata: { contentType: "application/json" },
  });
  return Response.json({ ok: true, count: ids.length });
}
