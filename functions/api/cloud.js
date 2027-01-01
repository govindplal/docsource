// The accounts of someone the owner let in (lib/cloud.js), for site/connect.js.
//   GET    { cloudflare: { state, why, live }, modal: { state, why, live } }
//   POST   { token, account? }   connects their Cloudflare account; { need: "account" } when it has to know which
//   POST   { modal: "ak-… as-…" } connects their Modal
//   POST   { leave: true }        deletes everything of theirs, a step each time, until { left: true }

import { connectCloudflare, connectModal, leave, planOf } from "../../lib/cloud.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequest({ request, data: { env } }) {
  if (!env.WHO) return json({ error: "The owner's plan is this site's own" }, 403);
  if (request.method === "GET") return json(await planOf(env));
  if (request.method !== "POST" || request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "Do this on the site" }, 403);
  try {
    const body = await request.json();
    if (body.leave) return json(await leave(env));
    if (body.modal) await connectModal(env, body.modal);
    else await connectCloudflare(env, String(body.token || "").trim(), String(body.account || "").trim());
  } catch (e) { return json({ error: String(e?.message || e).slice(0, 300), need: e?.need }, 400); }
  return json(await planOf(env));
}
