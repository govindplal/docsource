// Runs inside the X and Instagram pages themselves. It watches the requests the page
// already makes and picks out post ids: when you bookmark or save a post, and when your
// bookmarks or Saved page loads. It sends nothing anywhere; relay.js passes the ids on.
(() => {
  if (window.__docsourceHook) return;
  window.__docsourceHook = true;

  const host = location.hostname;
  const isX = /(^|\.)(x|twitter)\.com$/.test(host);
  const isIG = /(^|\.)instagram\.com$/.test(host);
  if (!isX && !isIG) return;

  const post = (kind, ids) => {
    const clean = [...new Set(ids.filter(Boolean))];
    if (clean.length) window.postMessage({ __docsource: true, kind, ids: clean }, location.origin);
  };

  // Instagram media ids turn into the short code in post links (base 64)
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const shortcode = (pk) => {
    let n = BigInt(String(pk).split("_")[0]);
    let s = "";
    while (n > 0n) { s = ALPHABET[Number(n % 64n)] + s; n /= 64n; }
    return s;
  };

  const X_BOOKMARKS = /\/graphql\/[^/?]+\/Bookmark(s|SearchTimeline|FolderTimeline)\b/;
  const X_SAVE = /\/graphql\/[^/?]+\/CreateBookmark\b/;
  const IG_SAVE = /\/(?:web\/save|media)\/(\d+)(?:_\d+)?\/save\/?/;
  const onIgSavedPage = () => /^\/[^/]+\/saved(\/|$)/.test(location.pathname);

  const wantsBody = (url) =>
    (isX && X_BOOKMARKS.test(url)) ||
    (isIG && onIgSavedPage() && /\/api\/v1\/feed\/saved\/|\/graphql\/query|\/api\/graphql/.test(url));

  // Posts you've actually saved, from an Instagram response. Every post Instagram sends carries
  // save fields, liked and feed posts included, so only has_viewer_saved: true counts.
  function igSavedCodes(text) {
    const found = new Set();
    const walk = (v, depth) => {
      if (!v || typeof v !== "object" || depth > 60) return;
      if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
      if (v.has_viewer_saved === true && typeof v.code === "string" && /^[A-Za-z0-9_-]{9,14}$/.test(v.code)) {
        found.add(v.code);
      }
      for (const k in v) { const x = v[k]; if (x && typeof x === "object") walk(x, depth + 1); }
    };
    const body = text.replace(/^for \(;;\);/, "");
    try {
      walk(JSON.parse(body), 0);
    } catch {
      // Some answers are several JSON documents, one per line
      for (const line of body.split("\n")) {
        try { walk(JSON.parse(line), 0); } catch { /* not JSON */ }
      }
    }
    return [...found];
  }

  function onResponse(url, text) {
    if (!text) return;
    if (isX && X_BOOKMARKS.test(url)) {
      post("x-page", [...text.matchAll(/"entryId":"tweet-(\d+)"/g)].map((m) => m[1]));
    } else if (isIG && onIgSavedPage()) {
      const codes = igSavedCodes(text);
      if (codes.length) post("ig-page", codes);
    }
  }

  function onRequest(url, body) {
    if (isX && X_SAVE.test(url)) {
      const m = String(body ?? "").match(/"tweet_id"\s*:\s*"(\d+)"/);
      if (m) post("x-save", [m[1]]);
    }
    if (isIG) {
      const m = url.match(IG_SAVE);
      if (m) post("ig-save", [shortcode(m[1])]);
    }
  }

  const urlOf = (input) => (typeof input === "string" ? input : input?.url || String(input || ""));

  const realFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = urlOf(input);
    try { onRequest(url, init?.body); } catch {}
    const result = realFetch.apply(this, arguments);
    if (wantsBody(url)) {
      result.then((res) => res.clone().text()).then((t) => onResponse(url, t)).catch(() => {});
    }
    return result;
  };

  const realOpen = XMLHttpRequest.prototype.open;
  const realSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__docsourceUrl = String(url);
    return realOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const url = this.__docsourceUrl || "";
    try { onRequest(url, body); } catch {}
    if (wantsBody(url)) {
      this.addEventListener("load", () => {
        try {
          const t = this.responseType === "" || this.responseType === "text" ? this.responseText
            : this.responseType === "json" ? JSON.stringify(this.response) : "";
          onResponse(url, t);
        } catch {}
      });
    }
    return realSend.apply(this, arguments);
  };
})();
