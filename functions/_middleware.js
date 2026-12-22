// Password gate for the whole site, pages and media alike.
// Set SITE_PASSWORD in Cloudflare Pages → Settings → Variables and secrets.

const COOKIE = "ds_session";
const YEAR = 60 * 60 * 24 * 365;

async function sessionToken(secret) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("docsource-session-v1"));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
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

function loginPage(next, failed) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>docsource</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,400..800&display=swap">
<style>
:root{--table:#E8EBEE;--paper:#fff;--ink:#191C21;--muted:#5B616C;--rule:#CDD2D8;--pencil:#B42A22;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--table:#1D2024;--paper:#292D32;--ink:#EDEFF1;--muted:#A4AAB3;--rule:#3A3F46;--pencil:#FF7468}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--table);color:var(--ink);font:15px/1.45 Archivo,system-ui,sans-serif}
form{background:var(--paper);padding:28px;border-radius:10px;width:min(360px,90vw)}
h1{margin:0 0 18px;font-size:24px;font-weight:760;font-variation-settings:"wdth" 125}
label{display:block;font-size:14px;color:var(--muted);margin-bottom:6px}
input{width:100%;box-sizing:border-box;height:42px;padding:0 12px;border:1px solid var(--rule);border-radius:8px;background:var(--table);color:var(--ink);font:inherit;font-size:16px}
button{margin-top:14px;width:100%;height:42px;border:0;border-radius:8px;background:var(--ink);color:var(--table);font:inherit;font-weight:600;cursor:pointer}
p{color:var(--pencil);font-size:14px;margin:10px 0 0}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
</style></head><body>
<form method="post" action="/login">
<h1>docsource</h1>
<label for="pw">Password</label>
<input id="pw" name="password" type="password" autocomplete="current-password" autofocus required>
<input type="hidden" name="next" value="${next.replace(/[^\w\-./#%:]/g, "")}">
<button type="submit">Open library</button>
${failed ? "<p>That password didn't match, try again</p>" : ""}
</form></body></html>`;
  return new Response(html, {
    status: failed ? 401 : 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

export async function onRequest({ request, env, next }) {
  const url = new URL(request.url);
  if (!env.SITE_PASSWORD) {
    return new Response("Set SITE_PASSWORD in the Cloudflare Pages settings, then redeploy", { status: 500 });
  }
  const token = await sessionToken(env.SITE_PASSWORD);

  if (url.pathname === "/login" && request.method === "POST") {
    const form = await request.formData();
    const target = String(form.get("next") || "/");
    const safe = target.startsWith("/") && !target.startsWith("//") ? target : "/";
    if (sameString(form.get("password"), env.SITE_PASSWORD)) {
      return new Response(null, {
        status: 303,
        headers: {
          location: safe,
          "set-cookie": `${COOKIE}=${token}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax`,
        },
      });
    }
    await new Promise((r) => setTimeout(r, 1200)); // slow down guessing
    return loginPage(safe, true);
  }

  if (url.pathname === "/logout") {
    return new Response(null, {
      status: 303,
      headers: { location: "/", "set-cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` },
    });
  }

  // The sync's doors to Workers AI and the search index: it has no password, so these check its
  // R2-backed key instead (lib/sync-key.js)
  if (url.pathname === "/api/sort-ai" || url.pathname === "/api/search-sync") return next();

  if (sameString(readCookie(request, COOKIE), token)) {
    const res = await next();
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
  return loginPage(url.pathname + url.hash, false);
}
