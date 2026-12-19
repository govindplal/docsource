// The whole library, streamed straight from R2 (no parsing, so it stays fast however big it gets).

export async function onRequestGet({ env }) {
  const obj = await env.MEDIA.get("data/index.json");
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  if (!obj) return new Response('{"items":[]}', { headers });
  return new Response(obj.body, { headers });
}
