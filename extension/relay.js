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

// X moved bookmarks to /i/history, which also has a Likes tab: only read while Bookmarks is chosen
function xBookmarksShown() {
  if (location.pathname.startsWith("/i/bookmarks")) return true;
  if (!location.pathname.startsWith("/i/history")) return false;
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  if (!tabs.length) return false;
  return tabs.some((t) => /bookmark/i.test(t.textContent) && t.getAttribute("aria-selected") === "true");
}

const onListPage = () => (isX && xBookmarksShown()) || (isIG && /^\/[^/]+\/saved(\/|$)/.test(location.pathname));

// The post's own link: the first link of the form /user/status/123 (photo and analytics
// links have more after the number, and quoted posts come after it)
function xPostId(article) {
  const own = [...article.querySelectorAll('a[href*="/status/"]')]
    .find((a) => /^\/[^/]+\/status\/\d+\/?$/.test(a.getAttribute("href") || ""));
  const href = own?.getAttribute("href")
    || article.querySelector('a[href*="/status/"] time')?.closest("a")?.getAttribute("href") || "";
  return href.match(/\/status\/(\d+)/)?.[1] || null;
}

function scan() {
  if (!onListPage()) return 0;
  const ids = [];
  if (isX) {
    for (const article of document.querySelectorAll("article")) {
      const id = xPostId(article);
      if (id) ids.push(id);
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
        const id = xPostId(article);
        if (id) ids.push(id);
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
    await sleep(isX ? 1200 : 1800);
    const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
    idle = seen.size > before ? 0 : idle + (atBottom ? 1 : 0.34);
  }
  // The whole list, so docsource can hide posts you've since unsaved, or that were never saved
  tell({ type: "import-done", platform: isX ? "x" : "ig", count: seen.size, ids: [...seen] });
  importing = false;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "import" && onListPage()) importAll();
});

// When you press Bookmark on a post anywhere on X, send that post straight away
if (isX) {
  document.addEventListener("click", (e) => {
    const button = e.target.closest?.('button, [role="button"]');
    const label = button?.getAttribute("aria-label") || button?.getAttribute("data-testid") || "";
    if (!/bookmark/i.test(label) || /remove|bookmarked|undo/i.test(label)) return;
    const article = button.closest("article");
    let id = article && xPostId(article);
    if (!id) id = location.pathname.match(/^\/[^/]+\/status\/(\d+)/)?.[1] || null;
    if (id) tell({ type: "found", kind: "x-save", ids: [id] });
  }, true);
}
