// Streams a video or image from the private R2 bucket, with range requests so videos can seek.

export async function onRequestGet({ request, data: { env }, params }) {
  const parts = Array.isArray(params.path) ? params.path : [params.path];
  const key = "media/" + parts.map(decodeURIComponent).join("/");
  if (key.includes("..")) return new Response("Bad path", { status: 400 });

  let obj;
  try {
    obj = await env.MEDIA.get(key, { range: request.headers, onlyIf: request.headers });
  } catch {
    // An unreadable Range header: send the whole file instead
    obj = await env.MEDIA.get(key);
  }
  if (obj === null) return new Response("Not found", { status: 404 });

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  if (!headers.get("content-type")) {
    const ext = key.split(".").pop().toLowerCase();
    const types = { mp4: "video/mp4", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
    headers.set("content-type", types[ext] || "application/octet-stream");
  }
  headers.set("etag", obj.httpEtag);
  headers.set("accept-ranges", "bytes");
  // A document's text changes when the document does; everything else never does
  headers.set("cache-control", key.endsWith("/doc.md") ? "private, no-cache" : "private, max-age=31536000, immutable");
  // Documents come from anywhere: never let one run as a page of this site
  headers.set("x-content-type-options", "nosniff");
  if (!/^(image\/(?!svg)|video\/|application\/pdf)/.test(headers.get("content-type"))) {
    headers.set("content-security-policy", "sandbox; default-src 'none'");
    if (!key.endsWith("/doc.md")) headers.set("content-disposition", "attachment");
  }

  if (!("body" in obj) || !obj.body) {
    return new Response(null, { status: 304, headers });
  }

  let status = 200;
  if (request.headers.has("range") && obj.range) {
    const r = obj.range;
    const isSuffix = typeof r.suffix === "number";
    const offset = isSuffix ? obj.size - r.suffix : (r.offset ?? 0);
    const length = isSuffix ? r.suffix : (r.length ?? obj.size - offset);
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    headers.set("content-length", String(length));
    status = 206;
  } else {
    headers.set("content-length", String(obj.size));
  }
  return new Response(obj.body, { status, headers });
}

export const onRequestHead = onRequestGet;
