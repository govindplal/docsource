// What may use docsource without the site's password: AI agents (over MCP) and the Drive script.
// Each is a connection in R2, auth/agents/<id>.json, with what it may do:
//   read   search and read the library      write  save notes, tag, list, bin
//   docs   only send documents in (the Drive script); it can't read anything
//   hear   only pass on what you type to Claude Code (functions/api/heard.js); it can't read anything
// The chat's (kind "chat", made by pipeline/chat.py) last one answer, and `tools` says the only ones it may use.
// All of them are kept together, whichever library they open: `who` says whose (nothing: the owner's, lib/people.js).
// Tokens look like dsk_<id>_<secret>; only the secret's hash is kept. Removing the file disconnects it.

export const SCOPES = ["read", "write", "docs", "hear"];
const ACCESS_MS = 7 * 86400e3; // for connections made by signing in (OAuth); they renew themselves
const GRACE_MS = 5 * 60e3; // a renewal whose answer got lost can be asked again with the same token

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const random = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
export async function sha256(text) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}
export function same(a, b) {
  const x = String(a ?? ""), y = String(b ?? "");
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

const keyOf = (id) => `auth/agents/${id}.json`;
const files = (env) => (env.ROOT || env).MEDIA;
const put = (env, id, data) => files(env).put(keyOf(id), JSON.stringify(data), { httpMetadata: { contentType: "application/json" } });
async function get(env, id) {
  const obj = /^[a-f0-9]{16}$/.test(id) ? await files(env).get(keyOf(id)) : null;
  return obj ? obj.json().catch(() => null) : null;
}

export function cleanScopes(scopes) {
  const all = (Array.isArray(scopes) ? scopes : String(scopes || "").split(/\s+/)).filter((s) => SCOPES.includes(s));
  const out = new Set(all);
  if (out.has("write")) out.add("read");
  return SCOPES.filter((s) => out.has(s));
}

// A token made by hand on the site: works until it's removed there
export async function createToken(env, name, scopes) {
  const id = random(8), secret = random(24);
  await put(env, id, { id, name: String(name || "Agent").trim().slice(0, 60) || "Agent", kind: "token", who: env.WHO, scopes: cleanScopes(scopes),
    created_at: Date.now(), access: await sha256(secret) });
  return { id, token: `dsk_${id}_${secret}` };
}

// A connection made by signing in: a short-lived token and one to renew it with
async function issue(env, conn) {
  const access = random(24), refresh = random(24);
  Object.assign(conn, { access: await sha256(access), access_until: Date.now() + ACCESS_MS, refresh: await sha256(refresh) });
  await put(env, conn.id, conn);
  return { access_token: `dsk_${conn.id}_${access}`, refresh_token: `dsr_${conn.id}_${refresh}`, token_type: "Bearer",
    expires_in: ACCESS_MS / 1000, scope: conn.scopes.join(" ") };
}
export const createConnection = (env, { name, scopes, client, who }) =>
  issue(env, { id: random(8), name: String(name || "Agent").slice(0, 60), kind: "oauth", client, who, scopes: cleanScopes(scopes), created_at: Date.now() });

export async function renew(env, token, client) {
  const m = String(token || "").match(/^dsr_([a-f0-9]{16})_([a-f0-9]{48})$/);
  const conn = m && (await get(env, m[1]));
  if (!conn || conn.kind !== "oauth" || !same(conn.client, client)) return null;
  const hash = await sha256(m[2]);
  const before = conn.before && conn.before.until > Date.now() ? conn.before.refresh : null;
  if (!same(hash, conn.refresh) && !(before && same(hash, before))) return null;
  conn.before = { refresh: hash, until: Date.now() + GRACE_MS };
  return issue(env, conn);
}

// The connection a request's token belongs to, or null
export async function verify(request, env, waitUntil) {
  if (env.KEY) return env.CONN || null; // in someone's own Worker: the site has checked it already (lib/cloud.js)
  const m = (request.headers.get("authorization") || "").match(/^Bearer\s+dsk_([a-f0-9]{16})_([a-f0-9]{48})$/i);
  const conn = m && (await get(env, m[1]));
  if (!conn || !same(await sha256(m[2]), conn.access)) return null;
  if (conn.access_until && conn.access_until < Date.now()) return null;
  if (Date.now() - (conn.used_at || 0) > 30 * 60e3) {
    // Read again before writing: a renewal in the meantime mustn't be undone
    const touch = get(env, conn.id).then((now) => now && put(env, conn.id, { ...now, used_at: Date.now() })).catch(() => {});
    if (waitUntil) waitUntil(touch); else await touch;
  }
  return conn;
}

export async function listAgents(env) {
  const found = await files(env).list({ prefix: "auth/agents/", limit: 1000 });
  const all = await Promise.all(found.objects.map((o) => files(env).get(o.key).then((x) => x?.json()).catch(() => null)));
  return all.filter((c) => c && c.kind !== "chat" && c.who === env.WHO).map(({ id, name, kind, scopes, created_at, used_at }) => ({ id, name, kind, scopes, created_at, used_at }))
    .sort((a, b) => b.created_at - a.created_at);
}

export async function revoke(env, id) {
  const conn = await get(env, String(id));
  if (conn && conn.who === env.WHO) await files(env).delete(keyOf(id));
}
