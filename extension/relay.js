// Passes post ids found by page-hook.js to the extension, reads links off your bookmarks
// and Saved pages as a fallback, and scrolls through them when you ask for a full import.

const isX = /(^|\.)(x|twitter)\.com$/.test(location.hostname);
const isIG = /(^|\.)instagram\.com$/.test(location.hostname);

const tell = (msg) => {
  try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch { /* extension reloaded */ }
};

window.addEventListener("message", (e) => {
  if (e.source !== window || !e.data || e.data.__docsource !== true) return;
  if (!Array.isArray(e.data.ids)) return;
  tell({ type: "found", kind: String(e.data.kind), ids: e.data.ids.map(String).slice(0, 500) });
});

const onListPage = () =>
  (isX && location.pathname.startsWith("/i/bookmarks")) ||
  (isIG && /^\/[^/]+\/saved(\/|$)/.test(location.pathname));

function scan() {
  if (!onListPage()) return 0;
  const ids = [];
  if (isX) {
    for (const article of document.querySelectorAll("article")) {
      // the first timestamp link in a post is the post itself; later ones are quoted posts
      const href = article.querySelector('a[href*="/status/"] time')?.closest("a")?.getAttribute("href") || "";
      const m = href.match(/\/status\/(\d+)/);
      if (m) ids.push(m[1]);
    }
    if (ids.length) tell({ type: "found", kind: "x-page", ids });
  } else {
    for (const a of document.querySelectorAll('main a[href*="/p/"], main a[href*="/reel/"]')) {
      const m = (a.getAttribute("href") || "").match(/\/(?:p|reel)\/([\w-]+)/);
      if (m) ids.push(m[1]);
    }
    if (ids.length) tell({ type: "found", kind: "ig-page", ids });
  }
  return ids.length;
}

// Remember the Instagram username when you open your own Saved page
function noteUser() {
  const m = isIG && location.pathname.match(/^\/([A-Za-z0-9._]+)\/saved(\/|$)/);
  if (m) tell({ type: "ig-user", user: m[1] });
}

let lastPath = "";
setInterval(() => {
  if (location.pathname !== lastPath) { lastPath = location.pathname; noteUser(); }
  scan();
}, 2000);

// Full import: scroll to the end, the way you would, and report as it goes
let importing = false;
async function importAll() {
  if (importing) return;
  importing = true;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const seen = new Set();
  let idle = 0;
  while (idle < 10) {
    const before = seen.size;
    const ids = [];
    if (isX) {
      document.querySelectorAll("article").forEach((article) => {
        const href = article.querySelector('a[href*="/status/"] time')?.closest("a")?.getAttribute("href") || "";
        const m = href.match(/\/status\/(\d+)/);
        if (m) ids.push(m[1]);
      });
    } else {
      document.querySelectorAll('main a[href*="/p/"], main a[href*="/reel/"]').forEach((a) => {
        const m = (a.getAttribute("href") || "").match(/\/(?:p|reel)\/([\w-]+)/);
        if (m) ids.push(m[1]);
      });
    }
    ids.forEach((id) => seen.add(id));
    if (ids.length) tell({ type: "found", kind: isX ? "x-page" : "ig-page", ids });
    tell({ type: "import-progress", platform: isX ? "x" : "ig", count: seen.size });
    window.scrollBy(0, Math.round(window.innerHeight * 0.85));
    await sleep(isX ? 1400 : 1800);
    const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
    idle = seen.size > before ? 0 : idle + (atBottom ? 1 : 0.34);
  }
  tell({ type: "import-done", platform: isX ? "x" : "ig", count: seen.size });
  importing = false;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "import" && onListPage()) importAll();
});
