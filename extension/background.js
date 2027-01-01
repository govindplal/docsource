// Collects post ids from the content scripts, sends new ones to docsource, and every few
// hours opens your bookmarks and Saved page in a minimised window to catch phone saves.

const DEFAULTS = { site: "https://docsource.pages.dev", igUser: "", everyHours: 3, auto: true };
const LIST_WAIT_MS = 20000;

const get = (keys) => chrome.storage.local.get(keys);
const set = (obj) => chrome.storage.local.set(obj);

async function settings() {
  const { settings: s } = await get("settings");
  return { ...DEFAULTS, ...(s || {}) };
}

async function schedule() {
  const s = await settings();
  await chrome.alarms.clear("check");
  if (s.auto) chrome.alarms.create("check", { delayInMinutes: 2, periodInMinutes: Math.max(1, s.everyHours) * 60 });
  chrome.alarms.create("flush", { periodInMinutes: 15 });
}

chrome.runtime.onInstalled.addListener(schedule);
chrome.runtime.onStartup.addListener(schedule);

// ---------- the laptop came on: ask docsource for a sync ----------
// When Chrome starts, or when you're back after the laptop slept, locked or sat idle for 30 minutes,
// send the saves waiting here and, a few minutes later (time for the catch-up check), ask for a sync.
// docsource skips it if one ran in the last 30 minutes; the hourly sync carries on either way.
const AWAY_MS = 30 * 60 * 1000;
const WAKE_GAP_MS = 45 * 60 * 1000; // ask at most this often

async function woke(reason) {
  const { lastWakeAt = 0 } = await get("lastWakeAt");
  if (Date.now() - lastWakeAt < WAKE_GAP_MS) return;
  await set({ lastWakeAt: Date.now(), wakeReason: reason });
  flush();
  chrome.alarms.create("wake-sync", { delayInMinutes: 3 });
}

async function askForSync() {
  await flush();
  const s = await settings();
  const { wakeReason = "the laptop came on" } = await get("wakeReason");
  try {
    const res = await fetch(`${s.site.replace(/\/+$/, "")}/api/sync-now`, { method: "POST", credentials: "include" });
    if (res.status === 401) {
      await log({ error: "Signed out of docsource: open your site in this Chrome and sign in", errorAt: Date.now() });
      return;
    }
    const r = await res.json().catch(() => ({}));
    await log({ syncAskedAt: Date.now(), syncAskedWhy: wakeReason, syncStarted: !!r.started, syncNote: r.reason || "" });
  } catch {
    await log({ syncAskedAt: Date.now(), syncAskedWhy: wakeReason, syncStarted: false, syncNote: "couldn't reach docsource" });
  }
}

chrome.idle.setDetectionInterval(10 * 60); // "idle" after 10 minutes without the keyboard or mouse
chrome.runtime.onStartup.addListener(() => woke("Chrome started"));
chrome.idle.onStateChanged.addListener(async (state) => {
  if (state !== "active") {
    const { awaySince } = await get("awaySince");
    if (!awaySince) await set({ awaySince: Date.now() });
    return;
  }
  const { awaySince } = await get("awaySince");
  await set({ awaySince: null });
  if (awaySince && Date.now() - awaySince >= AWAY_MS) woke("you came back to the laptop");
});

const platformOf = (kind) => (kind.startsWith("x") ? "x" : "ig");
const linkOf = (p, id) => (p === "x" ? `https://x.com/i/status/${id}` : `https://www.instagram.com/p/${id}/`);

async function addFound(kind, ids) {
  const p = platformOf(kind);
  const { sent = {}, pending = [] } = await get(["sent", "pending"]);
  const queued = new Set(pending.map((x) => x.key));
  const fresh = [];
  for (const id of ids) {
    if (!/^[\w-]{1,30}$/.test(id)) continue;
    const key = `${p}:${id}`;
    if (sent[key] || queued.has(key)) continue;
    queued.add(key);
    fresh.push({ key, p, id, saved: kind.endsWith("save") });
  }
  if (!fresh.length) return;
  // Saves you just made go first; list pages arrive newest first already
  await set({ pending: [...pending, ...fresh] });
  await badge();
  clearTimeout(addFound.timer);
  addFound.timer = setTimeout(flush, 3000);
}

async function log(patch) {
  const { status = {} } = await get("status");
  await set({ status: { ...status, ...patch } });
}

async function badge() {
  const { pending = [], status = {} } = await get(["pending", "status"]);
  const text = status.error ? "!" : pending.length ? String(Math.min(pending.length, 999)) : "";
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color: status.error ? "#B42A22" : "#191C21" });
}

let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    const { pending = [] } = await get("pending");
    if (!pending.length) return;
    const s = await settings();
    const batch = pending.slice(0, 500);
    const form = new FormData();
    form.append("links", batch.map((x) => linkOf(x.p, x.id)).join("\n"));
    let res;
    try {
      res = await fetch(`${s.site.replace(/\/+$/, "")}/api/add`, { method: "POST", body: form, credentials: "include" });
    } catch (e) {
      await log({ error: `Couldn't reach ${s.site}`, errorAt: Date.now() });
      return;
    }
    if (res.status === 401) {
      await log({ error: "Signed out of docsource: open your site in this Chrome and sign in", errorAt: Date.now() });
      return;
    }
    if (!res.ok) {
      await log({ error: `docsource answered ${res.status}`, errorAt: Date.now() });
      return;
    }
    const { sent = {}, pending: now = [], status = {} } = await get(["sent", "pending", "status"]);
    const done = new Set(batch.map((x) => x.key));
    batch.forEach((x) => { sent[x.key] = Date.now(); });
    await set({
      sent,
      pending: now.filter((x) => !done.has(x.key)),
      status: { ...status, error: "", lastSentAt: Date.now(), lastSentCount: batch.length, totalSent: (status.totalSent || 0) + batch.length },
    });
    if (now.length > batch.length) setTimeout(flush, 1000);
  } finally {
    flushing = false;
    await badge();
  }
}

// Open a list page out of sight, let it load its newest posts, then close it
// After a full import: the complete list of what's saved, so docsource can hide the rest
async function sendSavedList(platform, ids) {
  if (!["x", "ig"].includes(platform) || ids.length < 20) return;
  const s = await settings();
  try {
    const res = await fetch(`${s.site.replace(/\/+$/, "")}/api/saved-list`, {
      method: "POST", credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ platform, ids }),
    });
    if (!res.ok) await log({ error: `docsource answered ${res.status} to the saved list`, errorAt: Date.now() });
  } catch {
    await log({ error: `Couldn't reach ${s.site}`, errorAt: Date.now() });
  }
}

async function peek(url) {
  let win;
  try {
    win = await chrome.windows.create({ url, state: "minimized", focused: false });
  } catch {
    const tab = await chrome.tabs.create({ url, active: false });
    win = { tabId: tab.id };
  }
  await new Promise((r) => setTimeout(r, LIST_WAIT_MS));
  try {
    if (win.id !== undefined) await chrome.windows.remove(win.id);
    else await chrome.tabs.remove(win.tabId);
  } catch {}
}

async function check() {
  const s = await settings();
  await log({ checkingSince: Date.now() });
  await peek("https://x.com/i/bookmarks");
  if (s.igUser) await peek(`https://www.instagram.com/${encodeURIComponent(s.igUser)}/saved/all-posts/`);
  await log({ checkingSince: 0, lastCheckAt: Date.now() });
  await flush();
}

async function importAll(platform) {
  const s = await settings();
  if (platform === "ig" && !s.igUser) return { error: "Add your Instagram username first" };
  const url = platform === "x" ? "https://x.com/i/bookmarks"
    : `https://www.instagram.com/${encodeURIComponent(s.igUser)}/saved/all-posts/`;
  const tab = await chrome.tabs.create({ url, active: true });
  await log({ importing: platform, importCount: 0 });
  // Wait for the page, then ask its script to scroll through everything
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const t = await chrome.tabs.get(tab.id).catch(() => null);
    if (!t) return { error: "The tab was closed" };
    if (t.status === "complete" && i >= 4) break;
  }
  await chrome.tabs.sendMessage(tab.id, { type: "import" }).catch(() => {});
  return { ok: true, tabId: tab.id };
}

// "Save this page": sends the page as you see it, so pages behind a sign-in or built by scripts work too
async function savePage(tab) {
  if (!/^https?:/.test(tab.url || "")) return { error: "Only web pages can be saved" };
  const [found] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => {
    const page = document.documentElement.cloneNode(true);
    page.querySelectorAll('script:not([type="application/ld+json"]), style, svg, iframe, noscript').forEach((el) => el.remove());
    return page.outerHTML;
  } }).catch(() => []); // a PDF, say: docsource opens the link itself
  const form = new FormData();
  form.append("links", tab.url);
  form.append("title", tab.title || "");
  if (found?.result && found.result.length < 8e6) form.append("html", new Blob([found.result], { type: "text/html" }), "page.html");
  const { site } = await settings();
  try {
    const res = await fetch(`${site.replace(/\/+$/, "")}/api/add`, { method: "POST", body: form, credentials: "include" });
    if (res.status === 401) return { error: "Signed out: open your library in this Chrome, sign in and try again" };
    return res.ok ? { ok: true } : { error: `docsource answered ${res.status}, try again` };
  } catch {
    return { error: "Couldn't reach docsource, try again" };
  }
}

// What you type to Claude and ChatGPT, if you turned it on (listen.js). Chrome asks you for those two sites then, and
// forgets them when you turn it off
const AI_SITES = { origins: ["https://claude.ai/*", "https://chatgpt.com/*"] };
const listening = async () => (await chrome.scripting.getRegisteredContentScripts({ ids: ["listen"] })).length > 0;
async function listen(on) {
  if (on === (await listening())) return;
  if (on) await chrome.scripting.registerContentScripts([{ id: "listen", matches: AI_SITES.origins, js: ["listen.js"], runAt: "document_idle" }]).catch(() => {}); // asked twice at once
  else { await chrome.scripting.unregisterContentScripts({ ids: ["listen"] }); await chrome.permissions.remove(AI_SITES); }
}
// From what Chrome says and not from the popup, which its question can close. An update of the extension drops the script
// and keeps the permission
const follow = async () => listen(await chrome.permissions.contains(AI_SITES));
chrome.permissions.onAdded.addListener(follow);
chrome.permissions.onRemoved.addListener(follow);
chrome.runtime.onInstalled.addListener(follow);

// shortcut: one that can't be sent is lost, not kept for later. Worth a queue if people are often signed out
async function heard({ text, by }) {
  const { site } = await settings();
  const res = await fetch(`${site.replace(/\/+$/, "")}/api/memory`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ heard: text, by }) }).catch(() => null);
  if (res?.status === 401) await log({ error: "Signed out of docsource: open your site in this Chrome and sign in", errorAt: Date.now() });
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    switch (msg?.type) {
      case "found":
        await addFound(msg.kind, msg.ids || []);
        return reply({ ok: true });
      case "ig-user": {
        const s = await settings();
        if (!s.igUser) await set({ settings: { ...s, igUser: msg.user } });
        return reply({ ok: true });
      }
      case "import-progress":
        await log({ importing: msg.platform, importCount: msg.count });
        return reply({ ok: true });
      case "import-done":
        await log({ importing: "", importCount: msg.count, lastImport: { platform: msg.platform, count: msg.count, at: Date.now() } });
        await sendSavedList(msg.platform, msg.ids || []);
        await flush();
        if (sender.tab?.id) chrome.tabs.remove(sender.tab.id).catch(() => {});
        return reply({ ok: true });
      case "get-state": {
        const { status = {}, pending = [], sent = {} } = await get(["status", "pending", "sent"]);
        return reply({ settings: await settings(), listening: await listening(), status, pending: pending.length, sent: Object.keys(sent).length });
      }
      case "save-settings": {
        const s = await settings();
        await set({ settings: { ...s, ...msg.settings } });
        await schedule();
        return reply({ ok: true });
      }
      case "listen":
        await listen(msg.on);
        return reply({ ok: true });
      case "heard":
        if (await listening()) await heard(msg); // a page opened before it was turned off
        return reply({ ok: true });
      case "save-page":
        return reply(await savePage(msg.tab));
      case "check-now":
        check();
        return reply({ ok: true });
      case "import":
        return reply(await importAll(msg.platform));
      case "send-now":
        await flush();
        return reply({ ok: true });
      default:
        return reply({ ok: false });
    }
  })();
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "check") check();
  if (alarm.name === "flush") flush();
  if (alarm.name === "wake-sync") askForSync();
});
