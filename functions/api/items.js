// The whole library, streamed straight from R2 (no parsing, so it stays fast however big it gets). The browser
// keeps its copy and asks each time whether it's still the latest, so opening the site again is quick.

export async function onRequestGet({ request, data: { env } }) {
  const known = (request.headers.get("if-none-match") || "").replace(/^W\//, "").replaceAll('"', "");
  const obj = await env.MEDIA.get("data/index.json", known ? { onlyIf: { etagDoesNotMatch: known } } : undefined);
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-cache" };
  if (!obj) return new Response('{"items":[]}', { headers });
  headers.etag = `W/${obj.httpEtag}`; // weak: Cloudflare compresses it on the way
  if (!obj.body) return new Response(null, { status: 304, headers });
  return new Response(obj.body, { headers });
}
