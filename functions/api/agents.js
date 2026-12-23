// The "Agents and sources" panel: what's connected to docsource, and where documents come from.
//   GET    connections, and how Notion and Drive are doing
//   POST   { name, scopes }  makes a token, shown once
//   POST   { revoke: id }    disconnects one

import { cleanScopes, createToken, listAgents, revoke } from "../../lib/agents.js";
import { readJSON } from "../../lib/actions.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestGet({ request, env }) {
  const [agents, nt, gd] = await Promise.all([listAgents(env), readJSON(env.MEDIA, "data/sources/nt.json", null), readJSON(env.MEDIA, "data/sources/gd.json", null)]);
  const brief = (s) => s && { docs: Object.keys(s.docs || {}).length, updated_at: s.updated_at, error: s.error };
  return json({ address: `${new URL(request.url).origin}/mcp`, agents, sources: { notion: brief(nt), drive: brief(gd) } });
}

export async function onRequestPost({ request, env }) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "Do this on the site" }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ error: "Send JSON" }, 400); }
  if (body.revoke) { await revoke(env, body.revoke); return json({ ok: true, agents: await listAgents(env) }); }
  const scopes = cleanScopes(body.scopes);
  if (!scopes.length) return json({ error: "Choose what it may do" }, 400);
  const { token, id } = await createToken(env, body.name, scopes);
  return json({ ok: true, id, token, agents: await listAgents(env) });
}
