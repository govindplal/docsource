// A small page on its own: allowing an agent in (lib/oauth.js), saving from the phone (functions/share.js)

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const page = (body, status = 200) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>docsource</title>
<style>
:root{--table:#E8EBEE;--paper:#fff;--ink:#191C21;--muted:#5B616C;--rule:#CDD2D8;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--table:#1D2024;--paper:#292D32;--ink:#EDEFF1;--muted:#A4AAB3;--rule:#3A3F46}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--table);color:var(--ink);font:16px/1.5 Archivo,system-ui,sans-serif}
main{background:var(--paper);padding:28px;border-radius:10px;width:min(476px,92vw);box-sizing:border-box}
h1{margin:0 0 10px;font-size:21px;line-height:1.3}p{margin:0 0 14px}.why{color:var(--muted);font-size:14px;overflow-wrap:anywhere}
label{display:flex;gap:10px;align-items:flex-start;margin:0 0 14px}input{margin:4px 0 0;width:17px;height:17px;accent-color:var(--ink)}small{display:block;color:var(--muted);font-size:14px}
.row{display:flex;gap:10px;margin-top:20px}
a.btn{display:inline-flex;align-items:center;text-decoration:none}button,a.btn{height:42px;padding:0 18px;border-radius:8px;border:1px solid var(--rule);background:none;color:inherit;font:inherit;cursor:pointer;box-sizing:border-box}
button.go,a.go{background:var(--ink);border-color:var(--ink);color:var(--paper);font-weight:600}:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
</style></head><body><main>${body}</main></body></html>`, {
  status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", "referrer-policy": "same-origin" },
});
