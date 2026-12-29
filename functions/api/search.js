// The site's search box: lib/search.js does the searching.

import { search } from "../../lib/search.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestGet({ request, data: { env } }) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 300);
  if (!q) return json({ q, results: [] });
  if (!env.DB) return json({ q, results: [], error: "Search isn't set up yet" }, 503);
  return json(await search(env, q, url.searchParams.has("debug")));
}
