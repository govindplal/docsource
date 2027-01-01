// Empties someone's own library, a batch each time, when they leave (lib/cloud.js). It only exists in their own Worker,
// and only the site can ask: on the site itself, where the owner's library is, it does nothing at all.

export async function onRequestPost({ data: { env } }) {
  if (!env.KEY || !env.CHECKED) return Response.json({ error: "Not found" }, { status: 404 });
  // The owner's own storage, if someone connected the owner's Cloudflare account: everything has the same name there
  if (await env.MEDIA.head("auth/people.json")) return Response.json({ error: "This is the owner's library" }, { status: 409 });
  const { objects } = await env.MEDIA.list({ limit: 1000 });
  if (objects.length) await env.MEDIA.delete(objects.map((o) => o.key));
  return Response.json({ more: objects.length > 0 });
}
