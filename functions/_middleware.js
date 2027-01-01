// The gate for the whole site, pages and media alike. The owner gets in with the password (SITE_PASSWORD, in Cloudflare
// Pages → Settings → Variables and secrets) or their Google account, and people they let in with theirs (lib/people.js).
// It hands everything after it the right library, as data.env. Nothing else may read the site's own env.

import { resourceMetadata, serverMetadata } from "../lib/oauth.js";
import { forward } from "../lib/cloud.js";
import { esc } from "../lib/page.js";
import { personOf, whoIs } from "../lib/people.js";
import { fromGoogle, toGoogle } from "../lib/signin.js";
import { hasLanding } from "../lib/waitlist.js";

const COOKIE = "ds_session";
const YEAR = 60 * 60 * 24 * 365;
const CONNECT = ["/connect", "/connect.js", "/theme.js", "/loading.js", "/style.css", "/api/cloud"]; // the page that connects their account

// The owner's, or someone else's: "<who>.<signature>"
async function sessionToken(secret, who = "") {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`docsource-session-v1${who && `:${who}`}`));
  return (who && `${who}.`) + [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameString(a, b) {
  const x = new TextEncoder().encode(String(a ?? ""));
  const y = new TextEncoder().encode(String(b ?? ""));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

const DARK = "--table:#1D2024;--paper:#292D32;--ink:#EDEFF1;--muted:#A4AAB3;--rule:#3A3F46;--pencil:#FF7468;color-scheme:dark";
function loginPage(env, next, failed) {
  const google = !!env.GOOGLE_CLIENT_ID;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>docsource</title>
<script>try{var t=localStorage.getItem("theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}</script>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..800&display=swap">
<style>
:root{--table:#E8EBEE;--paper:#fff;--ink:#191C21;--muted:#5B616C;--rule:#CDD2D8;--pencil:#B42A22;color-scheme:light}
:root[data-theme="dark"]{${DARK}}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){${DARK}}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--table);color:var(--ink);font:15px/1.45 Archivo,system-ui,sans-serif}
form{background:var(--paper);padding:28px;border-radius:10px;width:min(416px,92vw);box-sizing:border-box}
h1{margin:0 0 18px;font-size:24px;font-weight:760;font-variation-settings:"wdth" 125}
label{display:block;font-size:14px;color:var(--muted);margin-bottom:6px}
input{width:100%;box-sizing:border-box;height:42px;padding:0 12px;border:1px solid var(--rule);border-radius:8px;background:var(--table);color:var(--ink);font:inherit;font-size:16px}
button{margin-top:14px;width:100%;height:44px;border:0;border-radius:8px;background:var(--ink);color:var(--table);font:inherit;font-weight:600;cursor:pointer}
details{margin-top:18px}summary{font-size:14px;color:var(--muted);cursor:pointer;padding:12px 0}
p{color:var(--pencil);font-size:14px;margin:10px 0 0}p.new{color:var(--muted);margin-top:18px}p.new a{color:var(--ink)}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
</style></head><body>
<form method="post" action="/login">
<h1>docsource</h1>
<input type="hidden" name="next" value="${esc(next)}">
${google ? '<button form="google" style="margin-top:0">Sign in with Google</button>\n<details><summary>Use the password</summary>' : ""}
<label for="pw">Password</label>
<input id="pw" name="password" type="password" autocomplete="current-password"${google ? "" : " autofocus"} required>
<button>Open library</button>${google ? "</details>" : ""}
${failed ? `<p role="alert">${esc(failed)}</p>` : ""}
${hasLanding(env) ? '<p class="new">New here? <a href="/#join">Join the waitlist</a></p>' : ""}
</form>${google ? `<form id="google" method="post" action="/login" hidden><input name="google" value="1"><input name="next" value="${esc(next)}"></form>` : ""}</body></html>`;
  return new Response(html, {
    status: failed ? 401 : 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

// In someone's own Worker (KEY is only there, lib/cloud.js): the site decided who this is, and proves it's the site with
// the key. Their sync and Modal come straight here, and have proof in their own storage (lib/sync-key.js)
function theirs({ request, env, next, data }) {
  const { pathname, search } = new URL(request.url);
  let said = {};
  try { said = JSON.parse(decodeURIComponent(request.headers.get("x-docsource-site"))) || {}; } catch { /* not the site */ }
  const site = sameString(said.key, env.KEY) && said.who === env.WHO;
  if (!site && !["/api/sort-ai", "/api/search-sync"].includes(pathname)) return new Response("Not found", { status: 404 });
  data.env = site ? { ...env, EMAIL: said.email, CONN: said.conn, CHECKED: true } : env;
  return next(new Request(env.HOME + pathname + search, request)); // the address they know
}

export async function onRequest({ request, env, next, data }) {
  if (env.KEY) return theirs({ request, env, next, data });
  const url = new URL(request.url);
  if (!env.SITE_PASSWORD) {
    return new Response("Set SITE_PASSWORD in the Cloudflare Pages settings, then redeploy", { status: 500 });
  }

  // How agents find out where to sign in (lib/oauth.js). Nothing private in these
  if (url.pathname === "/.well-known/oauth-protected-resource" || url.pathname === "/.well-known/oauth-protected-resource/mcp") return resourceMetadata(url.origin);
  if (url.pathname === "/.well-known/oauth-authorization-server") return serverMetadata(url.origin);
  // What a phone needs to install the site: its name and icons, nothing private
  if (url.pathname === "/manifest.webmanifest" || url.pathname.startsWith("/icons/")) return next();
  if (url.pathname.startsWith("/.well-known/")) return new Response("Not found", { status: 404 });

  if (url.pathname === "/api/erase") return new Response("Not found", { status: 404 }); // only inside someone's own Worker (lib/cloud.js leave)

  data.env = env; // the owner's, and what the doors below start from

  // What the landing page is made of, and its waitlist: for anyone
  const landing = hasLanding(env);
  if (landing && (/^\/(theme\.js$|landing($|\/|\.css$|\.js$))/.test(url.pathname) || url.pathname === "/api/waitlist")) return next();

  if (url.pathname === "/login" && request.method === "POST") {
    const form = await request.formData();
    const here = (to) => (/^\/(?![/\\])[^\\\s]*$/.test(to) ? to : "/");
    const safe = here(String(form.get("next") || "/"));
    const open = async (who, to) => new Response(null, {
      status: 303,
      headers: {
        location: to,
        "set-cookie": `${COOKIE}=${await sessionToken(env.SITE_PASSWORD, who)}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax`,
      },
    });
    if (form.has("google") && env.GOOGLE_CLIENT_ID) return toGoogle(env.GOOGLE_CLIENT_ID, url.origin, safe);
    if (form.has("id_token")) {
      const { email, why, next: to } = await fromGoogle(env.GOOGLE_CLIENT_ID, String(form.get("id_token")), request.headers.get("cookie"));
      const who = email ? await whoIs(env, email) : null;
      if (who != null) return open(who, here(to));
      return loginPage(env, safe, why || `${email} isn't on the list yet. Ask whoever told you about this docsource to let you in`);
    }
    if (form.has("error")) return loginPage(env, "/", "Google didn't sign you in. Try again"); // cancelled there, say
    if (sameString(form.get("password"), env.SITE_PASSWORD)) return open("", safe);
    await new Promise((r) => setTimeout(r, 1200)); // slow down guessing
    return loginPage(env, safe, "That password didn't match, try again");
  }

  if (url.pathname === "/logout") {
    return new Response(null, {
      status: 303,
      // What the browser kept of the library goes too: the next person may not be the same one
      headers: { location: "/", "clear-site-data": '"cache", "storage"', "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` },
    });
  }

  // The sync's doors to Workers AI and the search index: it has no password, so these check its
  // R2-backed key instead (lib/sync-key.js)
  if (url.pathname === "/api/sort-ai" || url.pathname === "/api/search-sync") return next();

  // Agents and the Drive script have no password either: each of these checks its own token (lib/agents.js),
  // which says whose library it opens. /oauth/authorize isn't here: allowing an agent in takes someone signed in
  if (["/mcp", "/api/ingest", "/api/heard", "/api/start", "/oauth/token", "/oauth/register"].includes(url.pathname)) return next();

  const cookie = readCookie(request, COOKIE) || "", who = cookie.match(/^([a-f0-9]{8})\./)?.[1] || "";
  const library = !sameString(cookie, await sessionToken(env.SITE_PASSWORD, who)) ? null : who ? await personOf(env, who) : env;
  if (library) {
    data.env = library;
    const asks = url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/");
    // Nobody the owner let in gets any further without a Cloudflare account of their own
    if (who && !library.REMOTE && !CONNECT.includes(url.pathname)) {
      return asks ? Response.json({ error: "Connect your Cloudflare account first" }, { status: 403 })
        : new Response(null, { status: 303, headers: { location: "/connect", "cache-control": "no-store" } });
    }
    if (url.pathname === "/login") return new Response(null, { status: 303, headers: { location: "/" } }); // in already
    const about = (asks || url.pathname === "/share") && !["/api/agents", "/api/cloud", "/api/people"].includes(url.pathname); // the library itself
    const res = await (about && library.REMOTE ? forward(request, library) : next());
    const out = new Response(res.body, res);
    out.headers.set("x-robots-tag", "noindex");
    // The sort page runs its speech model on several CPU threads, which needs cross-origin isolation
    if (/^\/sort($|[.-])/.test(url.pathname)) {
      out.headers.set("cross-origin-opener-policy", "same-origin");
      out.headers.set("cross-origin-embedder-policy", "credentialless");
    }
    return out;
  }

  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/")) {
    return new Response(JSON.stringify({ error: "signed out" }), {
      status: 401, headers: { "content-type": "application/json" },
    });
  }
  // Someone new gets the landing page. Anyone on their way to something in the library gets the sign-in
  if (landing && url.pathname === "/" && !url.search) {
    const page = await env.ASSETS.fetch(new URL("/landing", url));
    return new Response(page.body, { status: page.status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
  }
  return loginPage(env, url.pathname === "/login" ? "/" : url.pathname + url.search, "");
}
