// The saves that fit, by their ids: what the chat counted, for the library to show.
//   GET ?words=pricing&exactly=1&source=&category=&tag=&after=&before=&include_hidden=

import { idsOf } from "../../lib/library.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestGet({ request, data: { env } }) {
  if (!env.DB) return json({ error: "Search isn't set up yet" }, 503);
  try {
    return json({ ids: await idsOf(env, Object.fromEntries(new URL(request.url).searchParams)) });
  } catch (e) {
    return json({ error: String(e?.message || e).slice(0, 200) }, 400);
  }
}
