// Signing in for agents that connect by themselves (Claude, for one): OAuth 2.1 with PKCE. An agent
// says who it is, either with a web address describing it (a client ID metadata document) or by
// registering; you, signed in to docsource, see its name and allow it; it gets its own connection
// (lib/agents.js). Registrations aren't stored: the id handed out is the registration itself, signed.

import { cleanScopes, createConnection, renew, same, sha256 } from "./agents.js";
import { readJSON } from "./actions.js";

const CODE_MS = 5 * 60e3;
const OPEN = { "access-control-allow-origin": "*", "cache-control": "no-store" };
const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const json = (data, status = 200) => Response.json(data, { status, headers: OPEN });
const oops = (error, description, status = 400) => json({ error, error_description: description }, status);

async function sign(env, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(env.SITE_PASSWORD), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(`docsource-oauth-client-v1:${text}`)));
}

export function resourceMetadata(origin) {
  return json({ resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: ["read", "write"],
    bearer_methods_supported: ["header"], resource_name: "docsource" });
}
export function serverMetadata(origin) {
  return json({
    issuer: origin, authorization_endpoint: `${origin}/oauth/authorize`, token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`, response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"], scopes_supported: ["read", "write"],
    client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
  });
}

// Where an agent may be sent back to: a secure web address, this computer, or an app's own link
function goodRedirect(uri) {
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash || String(uri).length > 500) return false;
  if (u.protocol === "https:") return !u.username && !u.password;
  if (u.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  return ["cursor:", "vscode:", "vscode-insiders:", "claude:", "windsurf:"].includes(u.protocol);
}
// Exactly one the agent named; on this computer the port may differ (it's picked at sign-in)
function allowedRedirect(uri, list) {
  if (!goodRedirect(uri)) return false;
  if (list.includes(uri)) return true;
  const u = new URL(uri);
  if (u.protocol !== "http:") return false;
  return list.some((l) => {
    try { const x = new URL(l); return x.protocol === "http:" && x.hostname === u.hostname && x.pathname === u.pathname && x.search === u.search; } catch { return false; }
  });
}

export async function register(request, env) {
  let body;
  try { body = JSON.parse((await request.text()).slice(0, 20000)); } catch { return oops("invalid_client_metadata", "Send JSON"); }
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String).slice(0, 8) : [];
  if (!uris.length || !uris.every(goodRedirect)) return oops("invalid_redirect_uri", "Send https or localhost redirect_uris");
  const name = String(body.client_name || "An agent").slice(0, 60);
  const packed = b64url(enc.encode(JSON.stringify({ n: name, r: uris })));
  return json({
    client_id: `ds.${packed}.${await sign(env, packed)}`, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name,
    redirect_uris: uris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
  }, 201);
}

// { name, redirects, host } or null
async function clientOf(env, id) {
  const m = String(id || "").match(/^ds\.([\w-]+)\.([\w-]+)$/);
  if (m) {
    if (!same(await sign(env, m[1]), m[2])) return null;
    const { n, r } = JSON.parse(fromB64url(m[1]));
    return { name: n, redirects: r };
  }
  let url;
  try { url = new URL(id); } catch { return null; }
  if (url.protocol !== "https:" || url.pathname === "/" || url.hash || url.username || String(id).length > 300) return null;
  const res = await fetch(url, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (!res?.ok) return null;
  const text = await res.text();
  if (text.length > 20000) return null;
  let doc;
  try { doc = JSON.parse(text); } catch { return null; }
  if (doc.client_id !== String(id) || !Array.isArray(doc.redirect_uris)) return null;
  return { name: String(doc.client_name || url.hostname).slice(0, 60), redirects: doc.redirect_uris.map(String), host: url.hostname };
}

const page = (body, status = 200) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Connect to docsource</title>
<style>
:root{--table:#E8EBEE;--paper:#fff;--ink:#191C21;--muted:#5B616C;--rule:#CDD2D8;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--table:#1D2024;--paper:#292D32;--ink:#EDEFF1;--muted:#A4AAB3;--rule:#3A3F46}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--table);color:var(--ink);font:16px/1.5 Archivo,system-ui,sans-serif}
main{background:var(--paper);padding:28px;border-radius:10px;width:min(420px,88vw)}
h1{margin:0 0 10px;font-size:21px;line-height:1.3}p{margin:0 0 14px}.why{color:var(--muted);font-size:14px;overflow-wrap:anywhere}
label{display:flex;gap:10px;align-items:flex-start;margin:0 0 14px}input{margin:4px 0 0;width:17px;height:17px;accent-color:var(--ink)}small{display:block;color:var(--muted);font-size:14px}
.row{display:flex;gap:10px;margin-top:20px}button{height:42px;padding:0 18px;border-radius:8px;border:1px solid var(--rule);background:none;color:inherit;font:inherit;cursor:pointer}
button.go{background:var(--ink);border-color:var(--ink);color:var(--paper);font-weight:600}:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
</style></head><body><main>${body}</main></body></html>`, {
  status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", "referrer-policy": "same-origin" },
});
const refuse = (why) => page(`<h1>This connection can't be made</h1><p>${esc(why)}</p><p class="why">Nothing was shared. Start again from the app you're connecting</p>`, 400);

// The page where you allow an agent in. Only you reach it: the site's password comes first (_middleware.js)
export async function authorize(request, env) {
  const url = new URL(request.url);
  const posted = request.method === "POST";
  if (posted && request.headers.get("origin") !== url.origin) return refuse("The answer didn't come from this page");
  const form = posted ? await request.formData() : null;
  const p = (k) => String((posted ? form.get(k) : url.searchParams.get(k)) || "");
  const client = await clientOf(env, p("client_id"));
  if (!client) return refuse("The app didn't say who it is in a way that can be checked");
  const redirect = p("redirect_uri") || (client.redirects.length === 1 ? client.redirects[0] : "");
  if (!allowedRedirect(redirect, client.redirects)) return refuse("The app asked to be sent back to an address it didn't register");

  const back = (params) => {
    const to = new URL(redirect);
    for (const [k, v] of Object.entries({ ...params, state: p("state"), iss: url.origin })) if (v) to.searchParams.set(k, v);
    return new Response(null, { status: 302, headers: { location: to.href, "cache-control": "no-store" } });
  };
  if (p("response_type") !== "code") return back({ error: "unsupported_response_type" });
  if (p("code_challenge_method") !== "S256" || !/^[\w-]{43,128}$/.test(p("code_challenge"))) {
    return back({ error: "invalid_request", error_description: "PKCE with S256 is required" });
  }
  if (p("resource") && ![`${url.origin}/mcp`, url.origin, `${url.origin}/`].includes(p("resource"))) return back({ error: "invalid_target" });
  const wantsWrite = !p("scope") || p("scope").split(" ").includes("write");

  if (posted) {
    if (form.get("answer") !== "allow") return back({ error: "access_denied" });
    const code = b64url(crypto.getRandomValues(new Uint8Array(32)));
    await env.MEDIA.put(`auth/oauth-code/${await sha256(code)}.json`, JSON.stringify({
      client: p("client_id"), name: client.name, redirect, challenge: p("code_challenge"),
      scopes: form.get("write") && wantsWrite ? ["read", "write"] : ["read"], until: Date.now() + CODE_MS,
    }));
    return back({ code });
  }
  const to = new URL(redirect);
  const where = to.protocol === "http:" ? "an app on this computer" : to.protocol === "https:" ? to.hostname : `the ${to.protocol.slice(0, -1)} app`;
  const hidden = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "scope", "resource"]
    .map((k) => `<input type="hidden" name="${k}" value="${esc(k === "redirect_uri" ? redirect : p(k))}">`).join("");
  return page(`<h1>Let “${esc(client.name)}” use your docsource?</h1>
<p>It can search and read everything in your library: posts, documents and lists</p>
<p class="why">You'll go back to ${esc(where)}. The name is what the app calls itself, so only allow this if you just started connecting it</p>
<form method="post" action="/oauth/authorize">${hidden}
${wantsWrite ? `<label><input type="checkbox" name="write" value="1" checked><span>Let it add and change things too<small>Save notes and links, tag, add to lists, move to the bin. It can't delete anything for good</small></span></label>` : ""}
<div class="row"><button class="go" name="answer" value="allow">Allow</button><button name="answer" value="deny">Don't allow</button></div></form>`);
}

export async function token(request, env) {
  let form;
  try { form = await request.formData(); } catch { return oops("invalid_request", "Send a form"); }
  const p = (k) => String(form.get(k) || "");
  if (p("grant_type") === "refresh_token") {
    const out = await renew(env, p("refresh_token"), p("client_id"));
    return out ? json(out) : oops("invalid_grant", "Connect again");
  }
  if (p("grant_type") !== "authorization_code") return oops("unsupported_grant_type", "Use authorization_code or refresh_token");
  const key = `auth/oauth-code/${await sha256(p("code"))}.json`;
  const saved = await readJSON(env.MEDIA, key, null);
  await env.MEDIA.delete(key); // a code works once, whatever happens next
  if (!saved || saved.until < Date.now()) return oops("invalid_grant", "The code has expired");
  if (!same(saved.client, p("client_id")) || (p("redirect_uri") && p("redirect_uri") !== saved.redirect)) return oops("invalid_grant", "The code is for another app");
  const challenge = b64url(await crypto.subtle.digest("SHA-256", enc.encode(p("code_verifier"))));
  if (!same(challenge, saved.challenge)) return oops("invalid_grant", "The code verifier doesn't match");
  return json(await createConnection(env, { name: saved.name, scopes: cleanScopes(saved.scopes), client: saved.client }));
}
