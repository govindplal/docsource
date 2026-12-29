// What a post or document is close to in meaning: /api/related?id=… → { near: [{ id, score }] }, best first.
// The site adds what it knows itself (shared links, tags and places, and the connections you made).

import { ID } from "../../lib/ids.js";
import { near } from "../../lib/connections.js";

export async function onRequestGet({ request, data: { env } }) {
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!ID.test(id)) return Response.json({ error: "Unknown id" }, { status: 400 });
  return Response.json({ near: await near(env, id) }, { headers: { "cache-control": "private, max-age=600" } });
}
