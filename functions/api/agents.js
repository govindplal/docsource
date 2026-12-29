// The "Agents and sources" panel: what's connected to docsource, and where documents come from.
//   GET    connections, and how Notion and Drive are doing
//   POST   { name, scopes }  makes a token, shown once
//   POST   { revoke: id }    disconnects one
//   POST   { notion: token } reads their Notion from now on; "" stops. The owner's token is a secret on GitHub instead

import { cleanScopes, createToken, listAgents, revoke } from "../../lib/agents.js";
import { readJSON, writeJSON } from "../../lib/actions.js";
import { forward } from "../../lib/cloud.js";
import { syncSoon } from "../../lib/github.js";

const NOTION = "config/notion.json"; // read by the sync (pipeline/run.py)
const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestGet({ request, data: { env } }) {
  // With an account of their own: where documents come from is there, the connections are here
  if (env.REMOTE) return json({ ...(await (await forward(request, env)).json()), address: `${new URL(request.url).origin}/mcp`, agents: await listAgents(env) });
  const [agents, inbox, nt, gd, notion] = await Promise.all([listAgents(env), env.MEDIA.list({ prefix: "docs-inbox/gd_", limit: 1000 }), readJSON(env.MEDIA, "data/sources/nt.json", null), readJSON(env.MEDIA, "data/sources/gd.json", null), env.WHO ? env.MEDIA.head(NOTION) : null]);
  const brief = (s) => s && { docs: Object.keys(s.docs || {}).length, updated_at: s.updated_at, error: s.error };
  return json({ address: `${new URL(request.url).origin}/mcp`, agents, sources: { notion: brief(nt), notion_token: !!notion, drive: { docs: 0, ...brief(gd), waiting: inbox.objects.length } } }); // waiting: sent, and read at the next sync
}

export async function onRequestPost({ request, data: { env }, waitUntil }) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "Do this on the site" }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ error: "Send JSON" }, 400); }
  if (body.revoke) { await revoke(env, body.revoke); return json({ ok: true, agents: await listAgents(env) }); }
  if (env.WHO && "notion" in body) {
    if (env.REMOTE) return forward(new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(body) }), env);
    const secret = String(body.notion || "").trim();
    if (secret) {
      const r = await fetch("https://api.notion.com/v1/users/me", { headers: { authorization: `Bearer ${secret}`, "notion-version": "2022-06-28" } });
      if (!r.ok) return json({ error: r.status === 401 ? "Notion doesn't know that token" : `Notion answered ${r.status}` }, 400);
      await writeJSON(env.MEDIA, NOTION, { token: secret });
      waitUntil(syncSoon(env, 0).catch(() => {}));
    } else await env.MEDIA.delete(NOTION);
    return json({ ok: true, agents: await listAgents(env) });
  }
  const scopes = cleanScopes(body.scopes);
  if (!scopes.length) return json({ error: "Choose what it may do" }, 400);
  const { token, id } = await createToken(env, body.name, scopes);
  return json({ ok: true, id, token, agents: await listAgents(env) });
}
