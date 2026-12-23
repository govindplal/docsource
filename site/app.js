// docsource front end: loads the library from /api, lays it out, opens posts.

const $ = (s, el = document) => el.querySelector(s);
const state = {
  items: [], byId: new Map(), overrides: {}, keep: {}, notSaved: new Set(), status: {},
  src: "all", type: "all", q: "", cat: "all", tag: "all", view: "library", groups: {}, deleted: new Set(),
  tags: {}, // your tags: id → { add: [yours], hide: [the AI's you removed] }
  bin: {}, // posts waiting in the bin: id → { at, by }
  lists: {}, // your lists: id → { name, entries: [{ id, from, title, place, note, photos }] }
  rules: [], // what the AI learned from your instructions
  activity: [], // what you and the rules did, newest last
  ruleState: {}, // per rule: whether older posts are done, how many were checked
  settings: {}, // away_minutes: how long you're away before rules do older posts
  plan: null, askDone: null, // the AI's plan for the open post, and what was just done
  list: [], rendered: 0, cols: [], openId: null, openEntry: null, dirty: false, places: new Map(),
  build: null, hashOf: null, panel: null,
  found: null, // the search index's answer for the current words: { q, order: id → rank, why: id → reasons }
  seek: null, // where to open the next post: { id, m (which video or picture), t (seconds) }
};
const PAGE = 40;
const PLATFORM = { x: "X", ig: "Instagram", nt: "Notion", gd: "Google Drive", up: "Uploaded", nb: "Notes", wb: "Web" };
const DOCS = ["nt", "gd", "up", "nb"]; // where documents come from
const isDoc = (it) => !!it.doc;
// A saved web page is an article (its text) or a site (a link and a note): the AI's choice, or yours
const isSite = (it) => it.platform === "wb" && ({ media: "site", content: "article" }[state.overrides[it.id]] || it.doc.web) === "site";

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const media = (key) => (key ? `/media/${key.replace(/^media\//, "")}` : "");
const linkify = (html) => html.replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
const plain = (s) => linkify(esc(s));

function dur(sec) {
  if (!sec && sec !== 0) return "";
  const s = Math.round(sec), m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

function ago(ts) {
  if (!ts) return "";
  const d = Date.now() / 1000 - ts;
  if (d < 90) return "just now";
  if (d < 3600) return `${Math.round(d / 60)} minutes ago`;
  if (d < 86400 * 2) return `${Math.round(d / 3600)} hours ago`;
  return `${Math.round(d / 86400)} days ago`;
}

function day(ts) {
  return ts ? new Date(ts * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "";
}

// Small, safe Markdown: headings, lists, code, bold, italics, links
function md(src) {
  const lines = String(src || "").replace(/\r/g, "").split("\n");
  let html = "", list = null, para = [], code = null, rows = null;
  const inline = (t) => linkify(esc(t.replace(/\[\\\[[^\]]{1,12}\\\]\]\([^)]*\)/g, ""))) // without footnote marks, [\[1\]](…)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\(<a href="([^"]+)"[^>]*>[^<]*<\/a>\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\\([[\]()*_#~.-])/g, "$1");
  const flushPara = () => { if (para.length) { html += `<p>${inline(para.join(" "))}</p>`; para = []; } };
  const flushList = () => { if (list) { html += `</${list}>`; list = null; } };
  const flushTable = () => {
    if (rows?.length) html += `<div class="table"><table>${rows.map((r, i) => `<tr>${r.map((c) => (i ? `<td>${c}</td>` : `<th>${c}</th>`)).join("")}</tr>`).join("")}</table></div>`;
    rows = null;
  };
  for (const line of lines) {
    if (code !== null) {
      if (/^```/.test(line)) { html += `<pre><code>${esc(code)}</code></pre>`; code = null; } else code += (code ? "\n" : "") + line;
      continue;
    }
    if (/^```/.test(line)) { flushPara(); flushList(); code = ""; continue; }
    // Tables, as sheets and documents have them
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushPara(); flushList();
      if (!rows) rows = [];
      if (!/^[\s|:-]+$/.test(line) || !line.includes("-")) rows.push(line.trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => inline(c.trim().replace(/\\\|/g, "|"))));
      continue;
    }
    flushTable();
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flushPara(); flushList(); html += "<hr>"; continue; }
    const quote = line.match(/^\s*>\s?(.*)/);
    if (quote) { flushPara(); flushList(); html += `<blockquote>${inline(quote[1])}</blockquote>`; continue; }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    const ul = line.match(/^\s*[-*•]\s+(.*)/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)/);
    if (h) { flushPara(); flushList(); html += `<h3 class="l${h[1].length}">${inline(h[2])}</h3>`; }
    else if (ul || ol) {
      flushPara();
      const kind = ul ? "ul" : "ol";
      if (list !== kind) { flushList(); html += `<${kind}>`; list = kind; }
      html += `<li>${inline((ul || ol)[1])}</li>`;
    } else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line.trim()); }
  }
  if (code !== null) html += `<pre><code>${esc(code)}</code></pre>`;
  flushPara(); flushList(); flushTable();
  return html;
}

const allMedia = (it) => [...(it.media || [])];
const hasVideo = (it) => allMedia(it).some((m) => m.type === "video");
const hasImage = (it) => allMedia(it).some((m) => m.type === "image");

function displayOf(it) {
  if (it.status !== "ok") return "gone";
  if (!allMedia(it).length) return "text";
  return state.overrides[it.id] || it.ai?.display || "media";
}

function firstLine(s, n = 110) {
  const t = String(s || "").trim().split("\n").find((l) => l.trim()) || "";
  return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t;
}

function titleOf(it) {
  return it.doc?.title || it.ai?.title || firstLine(it.text) || firstLine(it.quote?.text) || it.article?.title ||
    (it.author?.handle ? `Post by @${it.author.handle}` : "Saved post");
}

function whoOf(it) {
  if (it.platform === "wb") return it.doc.path;
  if (isDoc(it)) return it.doc.type;
  if (it.platform === "up") return "Picture";
  return it.author?.handle ? `@${it.author.handle}` : PLATFORM[it.platform];
}

function fromLabel(it) {
  const v = allMedia(it).filter((m) => m.type === "video").length;
  const i = allMedia(it).filter((m) => m.type === "image").length;
  if (v) return v > 1 ? `from ${v} videos` : "from a video";
  return i > 1 ? `from ${i} images` : "from an image";
}

function haystack(it) {
  if (it._hay) return it._hay;
  const ai = it.ai || {};
  it._hay = [
    it.text, it.quote?.text, it.quote?.author?.handle, it.article?.title, it.article?.text,
    it.author?.handle, it.author?.name, it.location, it.doc?.title, it.doc?.path, ai.title, ai.summary, ai.content,
    ai.transcript, ai.on_screen_text, ai.kind, ai.category, ai.place, ...tagsOf(it), ...(ai.links || []),
  ].filter(Boolean).join("\n").toLowerCase();
  return it._hay;
}

// The AI's tags less the ones you removed, then yours (pipeline/search.py tags_of does the same)
function tagsOf(it) {
  const mine = state.tags[it.id];
  const hide = new Set(mine?.hide || []);
  const ai = (it.ai?.tags || []).filter((t) => !hide.has(String(t).toLowerCase()));
  const have = new Set(ai.map((t) => String(t).toLowerCase()));
  return [...ai, ...(mine?.add || []).filter((t) => !have.has(t))];
}
const hasTag = (it, tag) => tagsOf(it).some((t) => String(t).toLowerCase() === tag);

// Hidden: the AI marked it as just for fun (comedy, dance, memes...), or you hid it yourself
function isHidden(it) {
  const mine = state.keep[it.id];
  if (mine === true || mine === false) return !mine;
  if (state.notSaved.has(it.id)) return true; // not in your Instagram saves (liked, say)
  return it.ai?.useful === false;
}

const categoryOf = (it) => it.ai?.category || "";

// Where a post lives: the library, Hidden, the bin, or a group of your own. Deleted posts live nowhere
function placeOf(it) {
  if (state.deleted.has(it.id)) return null;
  if (state.bin[it.id]) return "bin";
  const group = state.groups[it.id];
  if (group) return `group:${group}`;
  return isHidden(it) ? "hidden" : "library";
}

const groupNames = () => [...new Set(Object.values(state.groups))].sort((a, b) => a.localeCompare(b));

function matches(it) {
  if (placeOf(it) !== state.view) return false;
  if (state.cat !== "all" && categoryOf(it) !== (state.cat === "none" ? "" : state.cat)) return false;
  if (state.tag !== "all" && !hasTag(it, state.tag)) return false;
  if (state.src === "docs" ? !DOCS.includes(it.platform) : state.src !== "all" && it.platform !== state.src) return false;
  const d = displayOf(it);
  if (state.type === "video" && !hasVideo(it)) return false;
  if (state.type === "image" && (!hasImage(it) || hasVideo(it))) return false;
  if (state.type === "text" && d !== "text") return false;
  if (state.type === "content" && d !== "content") return false;
  if (state.q) return searchHit(it);
  return true;
}

// Found by the search index (words, meaning or looks), or by the words in the browser while it answers
function searchHit(it) {
  if (state.found?.order.has(it.id)) return true;
  const hay = haystack(it);
  return state.q.split(/\s+/).every((term) => hay.includes(term));
}

const rankOf = (it) => state.found?.order.get(it.id) ?? Infinity;
const whyOf = (it) => (state.q && state.found?.why.get(it.id)) || null;

// ---------- data ----------
async function getJSON(url, opts) {
  const r = await fetch(url, { cache: "no-store", ...opts });
  if (r.status === 401) { location.reload(); throw new Error("signed out"); }
  if (!r.ok) {
    const said = await r.json().then((d) => d.error).catch(() => null);
    throw new Error(said || `${url} answered ${r.status}`);
  }
  return r.json();
}

const postJSON = (url, body) => getJSON(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function setItems(items) {
  state.items = items || [];
  state.byId = new Map(state.items.map((it) => [it.id, it]));
}

function absorbMeta(meta) {
  state.overrides = meta.overrides || {};
  state.keep = meta.keep || {};
  state.groups = meta.groups || {};
  state.deleted = new Set(meta.deleted || []);
  state.notSaved = new Set(meta.not_saved || []);
  absorb({ tags: meta.tags || {}, bin: { ids: meta.bin || {} }, lists: { lists: meta.lists || {} },
    rules: { rules: meta.rules || [] }, activity: { events: meta.activity || [] }, settings: meta.settings || {} });
  state.ruleState = meta.rule_state || {};
}

// What a change sent back: the files it rewrote
function absorb(changed = {}) {
  if (changed.tags) {
    state.tags = changed.tags;
    for (const it of state.items) delete it._hay;
  }
  if (changed.bin) state.bin = changed.bin.ids || {};
  if (changed.lists) state.lists = changed.lists.lists || {};
  if (changed.rules) state.rules = changed.rules.rules || [];
  if (changed.activity) state.activity = (changed.activity.events || []).slice(-200);
  if (changed.keep) state.keep = changed.keep;
  if (changed.groups) state.groups = changed.groups;
  if (changed.overrides) state.overrides = changed.overrides;
  if (changed.settings) state.settings = changed.settings;
}

async function act(body) {
  const r = await postJSON("/api/act", body);
  absorb(r.changed);
  return r;
}

async function load() {
  try {
    const [index, meta] = await Promise.all([getJSON("/api/items"), getJSON("/api/meta")]);
    setItems(index.items);
    absorbMeta(meta);
    state.status = meta.status || {};
  } catch (e) {
    $("#count").textContent = `Couldn't load the library (${e.message}), reload to try again`;
    return;
  }
  renderStatus();
  renderNotice();
  apply();
  openFromHash();
}

async function refreshMeta() {
  try {
    const meta = await getJSON("/api/meta");
    const wasRunning = !!state.status?.running;
    state.status = meta.status || {};
    renderStatus();
    const busy = $("#detail").open || $("#panel").open || menu.button;
    // While a sync runs (or just after one), pull in new posts unless a post is open
    if ((state.status.running || wasRunning) && !busy && !state.q && window.scrollY < 400) {
      const index = await getJSON("/api/items");
      if ((index.items || []).length !== state.items.length) {
        setItems(index.items);
        apply();
      }
    }
    // A sync's rules did something: show it
    if (!busy && (meta.activity || []).at(-1)?.id !== state.activity.at(-1)?.id) {
      absorbMeta(meta);
      renderNotice();
      apply();
    }
  } catch { /* status is optional */ }
}

function renderStatus() {
  const s = state.status || {};
  const parts = [];
  const live = s.running && Date.now() / 1000 - (s.running.updated_at || 0) < 600 ? s.running : null;
  if (live) parts.push(`Syncing now: ${live.fetched} saved in this run`);
  else parts.push(s.last_run ? `Last synced ${ago(s.last_run.finished_at)}` : "Not synced yet");
  const waiting = (s.queue || 0) + (s.inbox ? 1 : 0);
  if (s.queue) parts.push(`${s.queue} waiting to be fetched`);
  else if (s.inbox) parts.push("new links waiting");
  if (s.docs) parts.push(`${s.docs.toLocaleString()} ${s.docs === 1 ? "document" : "documents"} waiting to be read`);
  const needAI = state.items.filter((it) => it.needs_ai).length;
  const job = s.ai_job;
  const jobLive = job && ["starting", "loading models", "sorting"].includes(job.state) && Date.now() / 1000 - job.updated_at < 1200;
  if (jobLive) {
    const done = (job.sorted || 0) + (job.kept_existing || 0);
    parts.push(job.state === "sorting"
      ? `AI sorting in the cloud: ${done.toLocaleString()} of ${job.total.toLocaleString()}`
      : `AI sorting in the cloud is starting (${job.total.toLocaleString()} posts)`);
  }
  if (needAI && !jobLive) parts.push(`${needAI} waiting for AI`);
  const sj = s.search_job;
  if (sj && ["starting", "loading model", "transcribing"].includes(sj.state) && Date.now() / 1000 - sj.updated_at < 1200) {
    parts.push(`Listening to videos for search: ${(sj.done || 0).toLocaleString()} of ${(sj.total || 0).toLocaleString()}`);
  }
  const si = s.search;
  if (si && si.total && (si.posts < si.total * 0.98 || si.with_vectors < si.library * 0.95)) {
    parts.push(`Search index: ${Math.min(si.with_vectors, si.library).toLocaleString()} of ${si.library.toLocaleString()} library posts`);
  }
  const el = $("#status");
  el.textContent = parts.join(", ");
  if (state.items.some((it) => it.needs_ai && allMedia(it).length) && !jobLive) {
    const a = document.createElement("a");
    a.href = "/sort";
    a.textContent = "sort them on this computer";
    el.append(": ", a);
  }
  return waiting;
}

// ---------- grid ----------
function columnCount() {
  const w = $("#grid").clientWidth || window.innerWidth;
  const min = window.innerWidth < 720 ? 160 : 250;
  const gap = window.innerWidth < 720 ? 10 : 18;
  return Math.max(window.innerWidth < 360 ? 1 : 2, Math.floor((w + gap) / (min + gap)));
}

// ---------- menus ----------
const CHEVRON = '<svg viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4"/></svg>';
const TICK = '<svg class="tick" viewBox="0 0 14 10" aria-hidden="true"><path d="M1.5 5.2l3.4 3.3 7.6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const menu = { el: $("#menu"), button: null, items: [], pick: null, closed: { button: null, at: 0 } };
const canPop = typeof HTMLElement.prototype.showPopover === "function";
if (!canPop) menu.el.classList.add("nopop");
const menuOpen = () => (canPop ? menu.el.matches(":popover-open") : menu.el.classList.contains("shown"));

function setPick(button, label, on = false) {
  button.innerHTML = `<span>${esc(label)}</span>${CHEVRON}`;
  button.classList.toggle("on", on);
}

// items: { label, value, n, on (true for the current choice), danger, ask (a name to type, value(name) the choice) },
// { head: "a section" } or { sep: true }. pick(value) runs on a choice
function openMenu(button, items, pick, { find } = {}) {
  if (menu.button === button) return closeMenu(true);
  if (menu.closed.button === button && performance.now() - menu.closed.at < 300) return; // it was just closed by this click
  closeMenu();
  Object.assign(menu, { button, items, pick });
  const el = menu.el;
  // Inside an open dialog the menu has to live in it, or the dialog leaves it unclickable
  const host = button.closest("dialog[open]") || document.body;
  if (el.parentElement !== host) host.append(el);
  el.innerHTML = (find ? `<input class="menu-find" type="search" placeholder="${esc(find)}" aria-label="${esc(find)}" autocomplete="off">` : "") +
    items.map((it, i) => it.head ? `<p class="menu-head" role="presentation">${esc(it.head)}</p>`
      : it.sep ? '<hr role="separator">'
      : `<button type="button" class="menu-item${it.danger ? " danger" : ""}" role="${it.on === undefined ? "menuitem" : "menuitemradio"}"${it.on === undefined ? "" : ` aria-checked="${!!it.on}"`} data-i="${i}">${it.on ? TICK : "<span></span>"}<span class="l">${esc(it.label)}</span>${it.n != null ? `<span class="n">${Number(it.n).toLocaleString()}</span>` : ""}</button>`).join("");
  if (canPop) el.showPopover(); else el.classList.add("shown");
  button.setAttribute("aria-expanded", "true");
  placeMenu();
  (el.querySelector(".menu-find") || el.querySelector('.menu-item[aria-checked="true"]') || el.querySelector(".menu-item"))?.focus({ preventScroll: true });
}

function closeMenu(refocus = false) {
  const b = menu.button;
  if (!b) return;
  menu.button = null;
  b.setAttribute("aria-expanded", "false");
  if (menuOpen()) { if (canPop) menu.el.hidePopover(); else menu.el.classList.remove("shown"); }
  if (refocus && b.isConnected) b.focus({ preventScroll: true });
}

function placeMenu() {
  const el = menu.el, b = menu.button;
  if (!b || matchMedia("(max-width: 720px)").matches) { el.style.left = el.style.top = ""; return; }
  const r = b.getBoundingClientRect(), m = el.getBoundingClientRect();
  let left = b.dataset.align === "end" ? r.right - m.width : r.left;
  left = Math.max(8, Math.min(left, innerWidth - m.width - 8));
  let top = r.bottom + 4;
  if (top + m.height > innerHeight - 8 && r.top - m.height - 4 > 8) top = r.top - m.height - 4;
  el.style.left = `${left}px`;
  el.style.top = `${Math.max(8, top)}px`;
}

// A choice that needs a name first ("A new group…"): the menu turns into a small form
function askInMenu(it) {
  const el = menu.el;
  el.innerHTML = `<form class="menu-ask"><label for="menu-ask-input">${esc(it.ask)}</label>
    <input id="menu-ask-input" maxlength="60" required autocomplete="off"><div class="row"><button class="btn" type="submit">${esc(it.verb || "Move")}</button></div></form>`;
  placeMenu();
  el.querySelector("input").focus();
  el.querySelector("form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = e.target.elements[0].value.trim();
    if (!name) return;
    const pick = menu.pick;
    closeMenu(true);
    pick(it.value(name));
  });
}

menu.el.addEventListener("click", (e) => {
  const b = e.target.closest(".menu-item");
  if (!b) return;
  const it = menu.items[Number(b.dataset.i)];
  if (it.ask) return askInMenu(it);
  const pick = menu.pick;
  closeMenu(true);
  pick(it.value);
});
menu.el.addEventListener("keydown", (e) => {
  const items = [...menu.el.querySelectorAll(".menu-item:not([hidden])")];
  const i = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!items.length) return;
    const j = i < 0 ? (e.key === "ArrowDown" ? 0 : items.length - 1) : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[j].focus();
  } else if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    items[e.key === "Home" ? 0 : items.length - 1]?.focus();
  } else if (e.key === "Enter" && e.target.classList.contains("menu-find")) {
    e.preventDefault();
    items[0]?.click();
  } else if (e.key === "Tab") {
    e.preventDefault();
    closeMenu(true);
  } else if (e.key === "Escape" && !canPop) {
    closeMenu(true);
  }
  e.stopPropagation(); // arrows here don't page through posts
});
menu.el.addEventListener("input", (e) => {
  if (!e.target.classList.contains("menu-find")) return;
  const q = e.target.value.trim().toLowerCase();
  menu.el.querySelectorAll(".menu-item").forEach((b) => { b.hidden = !!q && !b.querySelector(".l").textContent.toLowerCase().includes(q); });
  menu.el.querySelectorAll(".menu-head, hr").forEach((x) => { x.hidden = !!q; });
});
menu.el.addEventListener("toggle", (e) => {
  if (e.newState !== "closed" || !menu.button) return;
  const b = menu.button;
  menu.button = null;
  menu.closed = { button: b, at: performance.now() };
  b.setAttribute("aria-expanded", "false");
  const at = document.activeElement;
  if (!at || at === document.body || menu.el.contains(at)) b.focus({ preventScroll: true });
});
document.addEventListener("pointerdown", (e) => {
  if (!canPop && menu.button && !menu.el.contains(e.target) && !menu.button.contains(e.target)) closeMenu();
});
window.addEventListener("resize", () => closeMenu());

// ---------- views ----------
const VIEW_NAMES = { library: "Library", hidden: "Hidden", bin: "Bin" };
const listOf = (v) => (v.startsWith("list:") ? state.lists[v.slice(5)] : null);
const viewName = (v) => VIEW_NAMES[v] || (v.startsWith("group:") ? v.slice(6) : listOf(v)?.name || v);
const inWords = (p) => (p === "library" ? "the library" : p === "hidden" ? "Hidden" : p === "bin" ? "the bin" : viewName(p));

function countPlaces() {
  const places = new Map();
  for (const it of state.items) {
    const p = placeOf(it);
    if (p) places.set(p, (places.get(p) || 0) + 1);
  }
  return places;
}

function categoryCounts() {
  const map = new Map();
  let none = 0;
  for (const it of state.items) {
    if (placeOf(it) !== state.view) continue;
    const c = categoryOf(it);
    if (c) map.set(c, (map.get(c) || 0) + 1); else none++;
  }
  return { map, none };
}

function tagCounts() {
  const map = new Map();
  for (const it of state.items) {
    if (placeOf(it) !== state.view) continue;
    for (const t of tagsOf(it)) { const k = String(t).toLowerCase(); map.set(k, (map.get(k) || 0) + 1); }
  }
  return map;
}

// The Where, category and tag menus' buttons, for what's in view
function renderMenus() {
  const places = state.places = countPlaces();
  if (state.view !== "library" && !places.has(state.view) && !listOf(state.view)) state.view = "library";
  const inList = state.view.startsWith("list:");
  const view = $("#view");
  setPick(view, viewName(state.view), state.view !== "library");
  view.hidden = places.size <= 1 && !Object.keys(state.lists).length;

  const cats = inList ? { map: new Map(), none: 0 } : categoryCounts();
  if (state.cat !== "all" && !(state.cat === "none" ? cats.none : cats.map.has(state.cat))) state.cat = "all";
  setPick($("#cat"), state.cat === "all" ? "All categories" : state.cat === "none" ? "Not sorted yet" : state.cat, state.cat !== "all");
  $("#cat").hidden = cats.map.size === 0;

  const tags = inList ? new Map() : tagCounts();
  if (state.tag !== "all" && !tags.has(state.tag)) state.tag = "all";
  setPick($("#tag"), state.tag === "all" ? "All tags" : state.tag, state.tag !== "all");
  $("#tag").hidden = tags.size === 0;
}

function openViewMenu(b) {
  const places = countPlaces();
  const n = (p) => places.get(p) || 0;
  const one = (p) => ({ label: viewName(p), value: p, n: n(p), on: state.view === p });
  const items = [one("library")];
  if (n("hidden")) items.push(one("hidden"));
  if (n("bin")) items.push(one("bin"));
  const groups = groupNames().filter((g) => places.has(`group:${g}`));
  if (groups.length) items.push({ head: "Your groups" }, ...groups.map((g) => one(`group:${g}`)));
  const lists = Object.entries(state.lists).sort((x, y) => x[1].name.localeCompare(y[1].name));
  if (lists.length) items.push({ head: "Your lists" }, ...lists.map(([id, l]) => ({ label: l.name, value: `list:${id}`, n: l.entries.length, on: state.view === `list:${id}` })));
  openMenu(b, items, (v) => { state.view = v; state.cat = "all"; state.tag = "all"; apply(); window.scrollTo(0, 0); });
}

function openCatMenu(b) {
  const { map, none } = categoryCounts();
  const all = [...map.values()].reduce((a, k) => a + k, none);
  const items = [{ label: "All categories", value: "all", n: all, on: state.cat === "all" }, { sep: true },
    ...[...map].sort((x, y) => y[1] - x[1]).map(([c, k]) => ({ label: c, value: c, n: k, on: state.cat === c }))];
  if (none) items.push({ label: "Not sorted yet", value: "none", n: none, on: state.cat === "none" });
  openMenu(b, items, (v) => { state.cat = v; apply(); });
}

function openTagMenu(b) {
  const counts = [...tagCounts()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, 400);
  const mine = new Set(Object.values(state.tags).flatMap((t) => t.add || []));
  const item = ([t, k]) => ({ label: t, value: t, n: k, on: state.tag === t });
  const yours = counts.filter(([t]) => mine.has(t)), ai = counts.filter(([t]) => !mine.has(t));
  const items = [{ label: "All tags", value: "all", on: state.tag === "all" }];
  if (yours.length) items.push({ head: "Your tags" }, ...yours.map(item));
  if (ai.length) items.push({ head: yours.length ? "The AI's tags" : "Tags" }, ...ai.map(item));
  openMenu(b, items, (v) => { state.tag = v; apply(); }, { find: counts.length > 12 ? "Find a tag" : null });
}

// Where a post can go: the library, Hidden, a group, a new group, the bin
function placeItems(here, current = false) {
  const mark = (v) => (current ? { on: v === here } : {});
  const items = [];
  for (const v of ["library", "hidden"]) if (current || v !== here) items.push({ label: viewName(v), value: v, ...mark(v) });
  const groups = groupNames().filter((g) => current || `group:${g}` !== here);
  if (groups.length) items.push({ head: "Your groups" }, ...groups.map((g) => ({ label: g, value: `group:${g}`, ...mark(`group:${g}`) })));
  items.push({ label: "A new group…", ask: "Name the new group", value: (name) => `group:${name}` });
  if (here !== "bin") items.push({ sep: true }, { label: "The bin", value: "bin", danger: true });
  return items;
}

function renderBulk() {
  const bar = $("#bulk");
  const n = state.list.length, v = state.view;
  const inList = v.startsWith("list:");
  bar.hidden = v === "library" || (!n && !inList);
  if (bar.hidden) return;
  $("#bulk-move").hidden = inList || v === "bin";
  setPick($("#bulk-move"), `Move these ${n.toLocaleString()} to`);
  $("#bulk-restore").hidden = v !== "bin";
  $("#bulk-restore").textContent = `Restore ${n === 1 ? "it" : `these ${n.toLocaleString()}`}`;
  $("#bulk-delete").hidden = inList || !n;
  $("#bulk-delete").textContent = v === "bin" && n === (state.places.get("bin") || 0)
    ? `Empty the bin: delete ${n === 1 ? "it" : `all ${n.toLocaleString()}`} for good`
    : `Delete these ${n.toLocaleString()} for good`;
  $("#bulk-drop-list").hidden = !inList;
}

function resetGrid() {
  state.rendered = 0;
  const grid = $("#grid");
  grid.innerHTML = "";
  state.cols = Array.from({ length: columnCount() }, () => {
    const c = document.createElement("div");
    c.className = "col";
    grid.append(c);
    return c;
  });
}

function apply() {
  renderMenus();
  if (state.view.startsWith("list:")) return applyList();
  state.build = buildTile;
  state.hashOf = (it) => `#p/${encodeURIComponent(it.id)}`;
  state.list = state.items.filter(matches);
  if (state.q && state.found) {
    state.list = state.list.map((it, i) => [it, i]).sort((a, b) => rankOf(a[0]) - rankOf(b[0]) || a[1] - b[1]).map(([it]) => it);
  }
  resetGrid();
  const total = state.places.get(state.view) || 0, n = state.list.length;
  const noun = state.items.some(isDoc) ? "posts and documents" : total === 1 ? "post" : "posts";
  const what = state.view === "library" ? `saved ${noun}`
    : state.view === "hidden" ? `hidden ${noun}, kept apart from the library`
    : state.view === "bin" ? `${noun} in the bin, deleted only when you empty it`
    : `${noun} in ${state.view.slice(6)}`;
  const count = $("#count");
  if (state.q && total) {
    count.textContent = `${n.toLocaleString()} ${n === 1 ? "post" : "posts"} for “${state.qRaw || state.q}”`;
    const elsewhere = new Map();
    for (const it of state.items) {
      const p = placeOf(it);
      if (p && p !== state.view && searchHit(it)) elsewhere.set(p, (elsewhere.get(p) || 0) + 1);
    }
    for (const [p, k] of elsewhere) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "linkish";
      b.dataset.gotoView = p;
      b.textContent = `${k.toLocaleString()} in ${inWords(p)}`;
      count.append(", ", b);
    }
  } else {
    count.textContent = !total ? "" : n === total ? `${total.toLocaleString()} ${what}` : `${n.toLocaleString()} of ${total.toLocaleString()} ${what}`;
  }
  renderEmpty(total, n);
  renderBulk();
  renderMore();
}

// A list: its entries, newest first
function applyList() {
  const listId = state.view.slice(5);
  const list = state.lists[listId];
  state.build = buildEntryTile;
  state.hashOf = (e) => `#e/${encodeURIComponent(listId)}/${encodeURIComponent(e.id)}`;
  const all = [...list.entries].reverse();
  state.list = state.q ? all.filter((e) => [e.title, e.place, e.note].join(" ").toLowerCase().includes(state.q)) : all;
  resetGrid();
  const n = state.list.length;
  $("#count").textContent = !all.length ? "" : n === all.length
    ? `${n.toLocaleString()} ${n === 1 ? "entry" : "entries"} in ${list.name}` : `${n.toLocaleString()} of ${all.length.toLocaleString()} entries in ${list.name}`;
  const el = $("#empty");
  el.hidden = n > 0;
  if (!n) el.innerHTML = all.length ? `<h2>Nothing matches</h2><p>Try fewer words</p>`
    : `<h2>${esc(list.name)} is empty</h2><p>Open a post and tell the AI to add it here</p>`;
  renderBulk();
  renderMore();
}

function renderEmpty(total, n) {
  const el = $("#empty");
  el.hidden = n > 0;
  if (n > 0) return;
  el.innerHTML = total ?
    `<h2>Nothing matches</h2><p>Try fewer words, or switch the filters back to All and Everything</p>` :
    `<h2>Your library is empty</h2>
     <p>Paste a few X or Instagram links, or upload your Instagram export, and the next sync fetches them with their videos, images and text</p>
     <button class="btn primary" type="button" data-open-add>Add links</button>`;
}

function renderMore() {
  const end = Math.min(state.rendered + PAGE, state.list.length);
  for (let i = state.rendered; i < end; i++) {
    const tile = state.build(state.list[i]);
    const col = state.cols.reduce((a, b) => (b.offsetHeight < a.offsetHeight ? b : a));
    col.append(tile);
  }
  state.rendered = end;
}

function badge(it) {
  const m = allMedia(it);
  const v = m.find((x) => x.type === "video");
  if (m.length > 1) {
    return `<span class="badge"><svg viewBox="0 0 10 10" aria-hidden="true"><rect x="0" y="2" width="7" height="8" rx="1"/><rect x="3" y="0" width="7" height="8" rx="1" opacity=".55"/></svg>${m.length}</span>`;
  }
  if (v) {
    return `<span class="badge"><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1 0l9 5-9 5z"/></svg>${v.gif ? "GIF" : dur(v.duration)}</span>`;
  }
  return "";
}

function metaLine(it, extra = "") {
  return `<div class="meta"><span class="who">${esc(whoOf(it))}</span>${extra}<span class="plat">${esc(it.doc?.by ? `by ${it.doc.by}` : it.platform === "wb" ? (isSite(it) ? "Website" : it.doc.type === "Website" ? "Article" : it.doc.type) : PLATFORM[it.platform])}</span></div>`;
}

// Why a post matched the search, in a line: what's said and when, what's on screen, which picture
const marked = (s) => esc(s || "").replace(/\u0001/g, "<mark>").replace(/\u0002/g, "</mark>");

function hitWhy(why) {
  return why.find((w) => w.k === "said" && w.t != null) || why.find((w) => w.k === "seen") || why[0];
}

function hitHTML(it, why) {
  if (!why?.length) return "";
  const w = hitWhy(why);
  const several = allMedia(it).length > 1 && w.m != null && !String(w.m).startsWith("q");
  const which = several ? ` in ${allMedia(it)[Number(w.m)]?.type === "video" ? "video" : "picture"} ${Number(w.m) + 1}` : "";
  const label = {
    said: w.t != null ? `Said at ${dur(w.t)}${which}` : "Said",
    seen: `Seen at ${dur(w.t)}${which}`,
    picture: `In picture ${Number(w.m) + 1}`,
    screen: "On screen",
    notes: isDoc(it) ? "" : "In the notes",
  }[w.k] || "";
  const text = w.s ? marked(w.s) : "";
  return `<p class="hit">${label ? `<span class="hit-k">${label}</span>` : ""}${label && text ? " " : ""}${text}</p>`;
}

// The picture to show for a post found by what's in it: the matching frame or picture
function hitPicture(it, why) {
  const w = why?.find((x) => x.k === "seen" || x.k === "picture");
  if (!w || String(w.m).startsWith("q")) return null;
  const [platform, post] = it.id.split(":");
  if (w.k === "seen") return { src: `/media/${platform}/${post}/frames/${w.m}_${w.t}.jpg`, label: `at ${dur(w.t)}` };
  const m = allMedia(it)[Number(w.m)];
  return m ? { src: media(m.thumb || m.key), label: `${Number(w.m) + 1} of ${allMedia(it).length}` } : null;
}

function buildTile(it) {
  const a = document.createElement("a");
  a.className = "tile";
  a.href = `#p/${encodeURIComponent(it.id)}`;
  const d = displayOf(it);
  const why = whyOf(it);
  if (why?.length) {
    const w = hitWhy(why);
    if (w.m != null && !String(w.m).startsWith("q")) a.dataset.seekM = w.m;
    if (w.t != null) a.dataset.seekT = w.t;
  }

  if (d === "gone") {
    a.href = it.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.innerHTML = `<div class="gone"><strong>Couldn't save this post</strong><br>${esc(it.error || "")}<br>Open it on ${PLATFORM[it.platform]} instead</div>`;
    return a;
  }

  if (isDoc(it) && isSite(it)) {
    const cover = it.doc.cover ? `<figure class="frame" style="aspect-ratio: 1.91"><img src="${media(it.doc.cover)}" alt="" loading="lazy" decoding="async"></figure>` : "";
    a.innerHTML = `${cover}<div class="clip site"><h3>${esc(it.doc.title)}</h3>
      <p>${esc(it.ai?.summary || it.doc.about || it.doc.problem && `Only the link is kept: ${it.doc.problem}` || "")}</p>${hitHTML(it, why)}${metaLine(it)}</div>`;
    return a;
  }

  if (d === "media") {
    const m = allMedia(it)[0];
    const ratio = m.width && m.height ? Math.min(Math.max(m.height / m.width, 0.5), 1.78) : 1;
    const found = hitPicture(it, why);
    const thumb = found?.src || media(m.thumb || m.poster || (m.type === "image" ? m.key : ""));
    a.innerHTML = `
      <figure class="frame" style="aspect-ratio: 1 / ${ratio.toFixed(3)}">
        ${thumb ? `<img src="${thumb}" alt="${esc(m.alt || titleOf(it))}" loading="lazy" decoding="async">` : ""}
        ${found ? `<span class="badge">${found.label}</span>` : badge(it)}
      </figure>
      <div class="cap"><p class="title">${esc(titleOf(it))}</p>${hitHTML(it, why)}${metaLine(it)}</div>`;
    return a;
  }

  const turned = d === "content";
  let body = turned ? (it.ai?.summary || firstLine(it.ai?.content, 400)) : (it.text || it.article?.text || "");
  if (isDoc(it)) body = body.replace(/\[\\\[[^\]]{1,12}\\\]\]\([^)]*\)/g, "").replace(/!?\[([^\]]*)\]\([^)\s]*\)?/g, "$1"); // a link's words, not its address
  const head = turned ? it.ai?.title : (it.doc?.title || it.article?.title || "");
  a.innerHTML = `
    <div class="clip ${turned ? "turned" : ""} ${it.quote ? "quoteish" : ""}">
      ${head ? `<h3>${esc(head)}</h3>` : ""}
      ${body ? `<p>${esc(body)}</p>` : ""}
      ${it.quote ? `<p class="q">@${esc(it.quote.author?.handle)}: ${esc(it.quote.text)}</p>` : ""}
      ${hitHTML(it, why)}
      ${metaLine(it, turned ? `<span class="from">${fromLabel(it)}</span>` : "")}
    </div>`;
  return a;
}

// An entry in one of your lists: its kept photos, its name and place
const entryPhotos = (e) => (e.photos || []).map((p) => ({ type: p.video ? "video" : "image", key: p.key }));

function buildEntryTile(e) {
  const a = document.createElement("a");
  a.className = "tile entry";
  a.href = state.hashOf(e);
  const photos = entryPhotos(e);
  const pic = photos.find((m) => m.type === "image");
  const place = e.place && e.place !== e.title ? `<p class="place">${esc(e.place)}</p>` : "";
  a.innerHTML = pic
    ? `<figure class="frame" style="aspect-ratio: 4 / 5"><img src="${media(pic.key)}" alt="${esc(e.title)}" loading="lazy" decoding="async">${photos.length > 1 ? `<span class="badge">${photos.length} photos</span>` : ""}</figure>
       <div class="cap"><p class="title">${esc(e.title)}</p>${place}</div>`
    : `<div class="clip"><h3>${esc(e.title)}</h3>${place}${e.note ? `<p>${esc(e.note)}</p>` : ""}</div>`;
  return a;
}

// ---------- detail ----------
function slideHTML(m, autoplay) {
  if (m.type === "video") {
    return `<video src="${media(m.key)}" ${m.poster ? `poster="${media(m.poster)}"` : ""} controls playsinline preload="metadata" ${m.gif ? "loop muted autoplay" : ""} ${autoplay ? "data-autoplay" : ""}></video>`;
  }
  return `<img src="${media(m.key)}" alt="${esc(m.alt || "")}">`;
}

function renderStage(it, autoplay, seek = null) {
  const stage = $("#stage");
  const list = allMedia(it);
  let i = seek?.m != null && list[Number(seek.m)] ? Number(seek.m) : 0;
  const first = i;
  const draw = () => {
    stage.innerHTML = `<div class="slide">${slideHTML(list[i], autoplay && i === first)}</div>` +
      (list.length > 1 ? `<div class="slider-ctl"><button type="button" data-s="-1" aria-label="Previous image or video">&#8249;</button><span>${i + 1} / ${list.length}</span><button type="button" data-s="1" aria-label="Next image or video">&#8250;</button></div>` : "");
    const v = stage.querySelector("video");
    if (v && seek?.t != null && i === first) {
      const go = () => { v.currentTime = Math.max(0, seek.t - 0.5); if (autoplay) v.play().catch(() => {}); };
      if (v.readyState >= 1) go(); else v.addEventListener("loadedmetadata", go, { once: true });
    } else if (v?.dataset.autoplay !== undefined) {
      v.play().catch(() => {});
    }
  };
  stage.onclick = (e) => {
    const b = e.target.closest("[data-s]");
    if (!b) return;
    i = (i + Number(b.dataset.s) + list.length) % list.length;
    autoplay = true;
    draw();
  };
  if (list.length) draw(); else stage.innerHTML = "";
}

function section(title, html, open = false) {
  if (!html) return "";
  return title ? `<section><details ${open ? "open" : ""}><summary>${title}</summary>${html}</details></section>` : `<section>${html}</section>`;
}

function renderReader(it) {
  const d = displayOf(it);
  const ai = it.ai || {};
  const hasMedia = allMedia(it).length > 0;
  const turned = d === "content";
  const overridden = !!state.overrides[it.id];
  if (isDoc(it)) return renderDoc(it);
  let html = `<div class="who-line"><strong>${esc(whoOf(it))}</strong>${it.author?.name ? `<span>${esc(it.author.name)}</span>` : ""}<span>${PLATFORM[it.platform]}${it.created_at ? `, ${day(it.created_at)}` : ""}</span></div>`;

  if (ai.title || it.article?.title) html += `<h2>${esc(ai.title || it.article.title)}</h2>`;

  if (turned) {
    html += `<p class="reveal"><button class="linkish" type="button" data-reveal>${$("#stage").classList.contains("open") ? "Hide" : "Show"} the ${hasVideo(it) ? "video" : allMedia(it).length > 1 ? "images" : "image"}</button></p>`;
    html += `<div class="md">${md(ai.content || ai.summary)}</div>`;
    if (it.text) html += section("Original caption", `<p class="post-text">${plain(it.text)}</p>`);
  } else {
    if (it.text) html += `<p class="post-text">${plain(it.text)}</p>`;
    if (it.article?.text) html += `<div class="md">${md(it.article.text)}</div>`;
  }

  if (it.quote) {
    const qm = (it.quote.media || []).filter((m) => m.key);
    html += `<div class="quote"><div class="who-line"><strong>@${esc(it.quote.author?.handle)}</strong><span>quoted</span></div>
      <p class="post-text">${plain(it.quote.text)}</p>
      ${qm.length ? `<div class="q-media">${qm.map((m) => `<a href="${media(m.key)}" target="_blank" rel="noopener"><img src="${media(m.thumb || m.poster || m.key)}" alt="" loading="lazy"></a>`).join("")}</div>` : ""}</div>`;
  }

  if (it.link?.url) html += `<p><a class="open-src" href="${esc(it.link.url)}" target="_blank" rel="noopener">${esc(it.link.title || it.link.url)}</a></p>`;

  if (!turned && hasMedia && ai.content) html += section("Notes from the AI", `<div class="md">${md(ai.content)}</div>`);
  if (ai.transcript) html += section("What's said", `<div class="pre">${plain(ai.transcript)}</div>`);
  if (ai.on_screen_text) html += section("Text on screen", `<div class="pre">${plain(ai.on_screen_text)}</div>`);
  if (ai.links?.length) html += section("Mentioned", `<ul class="links">${ai.links.map((l) => `<li>${plain(l)}</li>`).join("")}</ul>`, true);
  if (it.status === "ok") html += `<section class="ask" id="ask">${askHTML(it)}</section>`;
  html += tagsHTML(it) + controlsHTML(it);
  const reader = $("#reader");
  reader.innerHTML = html;
  reader.scrollTop = 0;
}

// Where it lives, how it's shown, its original, and deleting it
function controlsHTML(it) {
  const d = displayOf(it);
  const ai = it.ai || {};
  const hasMedia = allMedia(it).length > 0;
  const overridden = !!state.overrides[it.id];
  let control = "";
  const place = placeOf(it);
  const mine = state.keep[it.id];
  if (place === "bin") {
    const b = state.bin[it.id];
    control += `<p class="binned">In the bin since ${day(b.at / 1000)}, moved by ${esc(byWhom(b.by))}. <button class="linkish" type="button" data-restore>Restore it</button></p>`;
  }
  control += `<div class="row"><span id="place-label">Keep in</span>
      <button class="pick boxed" id="place" type="button" aria-haspopup="menu" aria-expanded="false" aria-labelledby="place-label place"><span>${esc(viewName(place))}</span>${CHEVRON}</button>
      ${mine === true || mine === false || state.groups[it.id] ? `<button class="linkish" type="button" data-place="ai">Use the AI's choice</button>` : ""}</div>`;
  if (state.notSaved.has(it.id) && mine !== true && !state.groups[it.id]) {
    control += `<p class="why">Hidden: it isn't in your Instagram saves, maybe you only liked it</p>`;
  }
  if (ai.category) {
    control += `<p class="why">${esc(ai.category)}${ai.place ? `: ${esc(ai.place)}` : ""}${ai.useful === false ? " (the AI hid it)" : ""}</p>`;
  }
  if (it.platform === "wb") {
    control += `<div class="row" style="margin-top:12px"><span>Keep as</span>
      <div class="seg" role="group" aria-label="Keep this page as">
        <button type="button" data-show="content" aria-pressed="${!isSite(it)}">Article</button>
        <button type="button" data-show="media" aria-pressed="${isSite(it)}">Link</button>
      </div>
      ${overridden ? `<button class="linkish" type="button" data-show="">Use the AI's choice</button>` : ""}</div>`;
  }
  if (hasMedia) {
    control += `<div class="row" style="margin-top:12px"><span>Show as</span>
      <div class="seg" role="group" aria-label="Show this post as">
        <button type="button" data-show="media" aria-pressed="${d === "media"}">Media</button>
        <button type="button" data-show="content" aria-pressed="${d === "content"}">Text</button>
      </div>
      ${overridden ? `<button class="linkish" type="button" data-show="">Use the AI's choice</button>` : ""}</div>`;
    if (ai.reason) control += `<p class="why">AI chose ${ai.display === "content" ? "text" : "media"}: ${esc(ai.reason)}</p>`;
    else if (it.needs_ai) control += `<p class="why">Waiting for the AI to look at this one</p>`;
  }
  return `<section>${control}<p class="row" style="margin-top:14px">${originalHTML(it)}${it.saved_at ? `<span class="why" style="margin:0">${isDoc(it) && it.platform !== "wb" ? "Last changed" : "Saved"} ${day(it.saved_at)}</span>` : ""}</p>
    <p class="row" style="margin-top:14px"><button class="linkish danger" type="button" data-delete>Delete for good</button></p></section>`;
}

function originalHTML(it) {
  const link = (href, label) => `<a class="open-src" href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`;
  if (it.doc?.file) return link(media(it.doc.file), "Open the original file");
  if (!it.url) return "";
  return link(it.url, { nt: "Open in Notion", gd: "Open in Google Drive", nb: "Open the page it's about", wb: "Open the page" }[it.platform] || `Open on ${PLATFORM[it.platform]}`);
}

// A document: its text in full, fetched when it's opened
const LONG = 150000; // characters shown before "Show the rest"
function renderDoc(it) {
  const d = it.doc;
  const reader = $("#reader");
  if (isSite(it)) {
    reader.innerHTML = `<div class="who-line"><strong>Website</strong><span>${esc(d.path)}</span></div>
      ${d.cover ? `<img class="cover" src="${media(d.cover)}" alt="">` : ""}<h2>${esc(d.title)}</h2>
      ${it.ai?.summary || d.about ? `<p class="post-text">${esc(it.ai?.summary || d.about)}</p>` : ""}
      ${d.problem ? `<p class="why">Only the link is kept: ${esc(d.problem)}. To keep more, open it on your laptop and save it with the extension</p>` : it.needs_ai ? `<p class="why">The AI hasn't looked at this one yet</p>` : ""}
      <p><a class="btn primary" href="${esc(it.url)}" target="_blank" rel="noopener">Open the site</a></p>
      ${d.inside?.length ? `<section><h3>What's inside</h3><ul class="inside">${d.inside.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></section>` : ""}
      <section class="ask" id="ask">${askHTML(it)}</section>${tagsHTML(it)}${controlsHTML(it)}`;
    reader.scrollTop = 0;
    return;
  }
  const facts = [d.path && (it.platform === "nt" ? `in ${d.path}` : d.path), d.by && `by ${d.by}`, d.words && `${d.words.toLocaleString()} ${d.words === 1 ? "word" : "words"}`].filter(Boolean);
  const summary = it.ai?.summary && d.words > 200 ? `<p class="doc-sum">${esc(it.ai.summary)}</p>` : "";
  reader.innerHTML = `<div class="who-line"><strong>${esc(d.type === "Website" ? "Article" : d.type)}</strong>${facts.map((f) => `<span>${esc(f)}</span>`).join("")}</div>
    <h2>${esc(d.title)}</h2>${summary}<div class="md doc" id="doc-text"></div>
    <section class="ask" id="ask">${askHTML(it)}</section>${tagsHTML(it)}${controlsHTML(it)}`;
  reader.scrollTop = 0;
  showDocText(it);
}

async function showDocText(it, all = false) {
  const key = `${it.id} ${it.doc.sha || ""}`;
  if (state.docText?.key !== key) {
    $("#doc-text").innerHTML = `<p class="why">Opening…</p>`;
    try {
      const r = await fetch(media(it.doc.text));
      if (!r.ok) throw new Error(r.status === 404 ? "its text is missing" : r.status);
      state.docText = { key, text: await r.text() };
    } catch (e) {
      const box = $("#doc-text");
      if (state.openId === it.id && box) box.innerHTML = `<p class="why">Couldn't open the text (${esc(e.message)}). Close it and try again</p>`;
      return;
    }
  }
  const box = $("#doc-text");
  if (state.openId !== it.id || !box) return;
  let text = state.docText.text;
  // The title is already above the text
  const first = text.match(/^#\s+(.+)\n?/);
  if (first && first[1].trim().toLowerCase() === it.doc.title.toLowerCase()) text = text.slice(first[0].length);
  const cut = !all && text.length > LONG * 1.2 ? text.lastIndexOf("\n", LONG) : -1;
  box.innerHTML = md(cut > 0 ? text.slice(0, cut) : text) + (cut > 0 ? `<p><button class="btn" type="button" data-doc-rest>Show the rest</button></p>` : "");
}

// Tags: the AI's and yours. Click one to see every post with it, × to take it off
function tagsHTML(it) {
  const tags = tagsOf(it);
  const mine = new Set(state.tags[it.id]?.add || []);
  const known = [...new Set(state.items.slice(0, 4000).flatMap((x) => tagsOf(x).map((t) => String(t).toLowerCase())))].slice(0, 400);
  return `<section class="tagbox"><h3>Tags</h3>
    ${tags.length ? `<ul class="tags">${tags.map((t) => `<li><button class="tag${mine.has(t) ? " mine" : ""}" type="button" data-tag-filter="${esc(t)}" title="Show every post tagged ${esc(t)}">${esc(t)}</button><button class="tag-x" type="button" data-tag-remove="${esc(t)}" aria-label="Remove the tag ${esc(t)}">&#215;</button></li>`).join("")}</ul>` : ""}
    <form class="tag-add" id="tag-add"><label class="sr" for="tag-new">Add tags, separated by commas</label>
      <input id="tag-new" maxlength="120" placeholder="Add a tag" list="tag-names" autocomplete="off"><button class="btn" type="submit">Add</button>
      <datalist id="tag-names">${known.map((t) => `<option value="${esc(t)}">`).join("")}</datalist></form></section>`;
}

// Telling the AI what to do with the post: what you said, its plan, and what was done
function askHTML(it) {
  const p = state.plan?.id === it.id ? state.plan : null;
  return `<form id="ask-form"><label for="ask-text">Tell the AI what to do with this ${isDoc(it) ? "document" : "post"}</label>
      <textarea id="ask-text" rows="2" maxlength="800" placeholder="${isDoc(it) ? "Tag this work and add it to my reading list" : "Add this to my places to visit with its photos, then remove the post"}">${esc(p?.instruction || "")}</textarea>
      <div class="row"><button class="btn" type="submit" id="ask-go"${p?.busy ? " disabled" : ""}>${p?.busy ? "Planning…" : "Plan it"}</button>
      <p class="why" id="ask-msg" role="status">${esc(p?.busy ? waitText(p) : p?.error || (p && !p.understood ? p.reply || "The AI couldn't turn that into something it can do" : ""))}</p></div></form>
    <div id="ask-out">${planHTML(it)}</div>`;
}

function planHTML(it) {
  const done = state.askDone?.id === it.id ? state.askDone : null;
  if (done) return `<p class="done"><strong>Done:</strong> ${esc(done.did)}${done.rule ? ". New posts like it get the same from now on: see Rules the AI learned in the menu" : ""}</p>`;
  const p = state.plan?.id === it.id ? state.plan : null;
  if (!p || p.busy || p.error || !p.understood) return "";
  const rule = p.rule || (it.ai?.category ? { name: it.ai.category, categories: [it.ai.category], condition: "", check: "category", suggested: false } : null);
  return `<div class="plan"><p>${esc(p.reply || "Here's the plan")}</p>
    <ul>${p.actions.map((a) => `<li>${esc(capital(describeAct(a)))}</li>`).join("")}</ul>
    ${rule ? `<label class="check"><input type="checkbox" id="plan-rule"${rule.suggested === false ? "" : " checked"}><span>Do the same to posts like it from now on<small>${esc(ruleScope(rule))}</small></span></label>` : ""}
    <div class="row"><button class="btn primary" type="button" data-plan-do>Do it</button><button class="linkish" type="button" data-plan-cancel>Cancel</button></div></div>`;
}

function renderAsk(it) {
  const box = $("#ask");
  if (!box || state.openId !== it.id) return;
  const typed = $("#ask-text")?.value;
  box.innerHTML = askHTML(it);
  if (typed != null && state.plan?.id !== it.id) $("#ask-text").value = typed;
}

// A list entry, in the same window as a post
function renderEntry(listId, e) {
  const list = state.lists[listId];
  const photos = entryPhotos(e);
  $(".detail-inner").classList.toggle("textonly", !photos.length);
  $("#stage").classList.remove("open");
  renderStage({ media: photos }, false);
  const src = state.byId.get(e.from);
  const alive = src && !state.deleted.has(src.id);
  const origin = e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">the original</a>` : "";
  let html = `<div class="who-line"><strong>${esc(list.name)}</strong><span>Added ${day(e.at / 1000)}${String(e.by).startsWith("rule:") ? " by a rule" : agentName(e.by) ? ` by ${esc(agentName(e.by))}` : ""}</span></div>
    <h2>${esc(e.title)}</h2>
    ${e.place && e.place !== e.title ? `<p class="why" style="margin:0 0 14px">${esc(e.place)}</p>` : ""}
    ${e.note ? `<div class="md">${md(e.note)}</div>` : ""}
    <section><h3>Saved from</h3>${alive
      ? `<p class="entry-from"><a href="#p/${encodeURIComponent(src.id)}">${esc(titleOf(src))}</a>${isDoc(src) ? `, ${esc(whoOf(src))}` : src.platform === "up" ? ", a picture you added" : `, by ${esc(whoOf(src))} on ${PLATFORM[src.platform]}`}${state.bin[src.id] ? " (in the bin)" : ""}</p>`
      : `<p class="why">That post was deleted. The photos here are kept${origin ? `, and you can still open ${origin}` : ""}</p>`}
    <p class="row" style="margin-top:16px"><button class="linkish danger" type="button" data-unlist>Remove from ${esc(list.name)}</button></p></section>`;
  const reader = $("#reader");
  reader.innerHTML = html;
  reader.scrollTop = 0;
}

function renderDetail(it) {
  const d = displayOf(it);
  const inner = $(".detail-inner");
  const stage = $("#stage");
  const textOnly = d === "content" || d === "text";
  const seek = state.seek?.id === it.id ? state.seek : null;
  state.seek = null;
  inner.classList.toggle("textonly", textOnly);
  stage.classList.remove("open");
  // Found by something said or seen at a moment: open the video there, even on a post shown as text
  if (seek?.t != null && textOnly && hasVideo(it)) stage.classList.add("open");
  renderStage(it, !textOnly || !!seek, seek);
  renderReader(it);
}

function openFromHash() {
  const m = location.hash.match(/^#p\/(.+)$/);
  const en = location.hash.match(/^#e\/([^/]+)\/(.+)$/);
  const dlg = $("#detail");
  if (en) {
    const listId = decodeURIComponent(en[1]), id = decodeURIComponent(en[2]);
    const entry = state.lists[listId]?.entries.find((x) => x.id === id);
    if (!entry) return;
    closeMenu();
    state.openId = null;
    state.openEntry = { listId, id };
    renderEntry(listId, entry);
    if (!dlg.open) dlg.showModal();
    return;
  }
  if (!m) {
    if (dlg.open) dlg.close();
    return;
  }
  const id = decodeURIComponent(m[1]);
  const it = state.byId.get(id);
  if (!it) return;
  closeMenu();
  if (state.openId !== id) { state.plan = null; state.askDone = null; }
  state.openId = id;
  state.openEntry = null;
  renderDetail(it);
  if (!dlg.open) dlg.showModal();
}

function step(dir) {
  const entries = !!state.openEntry;
  const i = state.list.findIndex((x) => x.id === (entries ? state.openEntry.id : state.openId));
  if (i < 0) return;
  let j = i + dir;
  while (!entries && state.list[j] && displayOf(state.list[j]) === "gone") j += dir;
  const next = state.list[j];
  if (next) history.replaceState(null, "", state.hashOf(next)), openFromHash();
}

function closeDetail() {
  closeMenu();
  $("#stage").innerHTML = "";
  if (/^#[pe]\//.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  state.openId = null;
  state.openEntry = null;
  state.plan = null;
  state.askDone = null;
  if (state.dirty) { state.dirty = false; apply(); }
}

async function setDisplay(id, display) {
  const prev = state.overrides[id];
  if (display) state.overrides[id] = display; else delete state.overrides[id];
  state.dirty = true;
  const it = state.items.find((x) => x.id === id);
  renderDetail(it);
  try {
    const r = await getJSON("/api/override", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, display: display || null }),
    });
    if (r.overrides) state.overrides = r.overrides;
  } catch (e) {
    if (prev) state.overrides[id] = prev; else delete state.overrides[id];
    renderDetail(it);
    alert(`Couldn't save that choice (${e.message})`);
  }
}

// Move posts to the library, Hidden or a group ("ai" puts them back where the AI put them)
async function setPlace(ids, place) {
  const before = { keep: { ...state.keep }, groups: { ...state.groups } };
  const body = { ids };
  if (place === "ai") Object.assign(body, { keep: null, group: null });
  else if (place === "library") Object.assign(body, { keep: true, group: null });
  else if (place === "hidden") Object.assign(body, { keep: false, group: null });
  else if (place.startsWith("group:")) body.group = place.slice(6);
  for (const id of ids) {
    if ("keep" in body) { if (body.keep === null) delete state.keep[id]; else state.keep[id] = body.keep; }
    if (body.group) state.groups[id] = body.group; else if ("group" in body) delete state.groups[id];
  }
  afterChange();
  try {
    const r = await getJSON("/api/override", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    if (r.keep) state.keep = r.keep;
    if (r.groups) state.groups = r.groups;
  } catch (e) {
    Object.assign(state, before);
    afterChange();
    alert(`Couldn't save that (${e.message})`);
  }
}

async function deletePosts(ids) {
  const one = ids.length === 1;
  const ok = confirm(one
    ? "Delete this post for good? Its media is removed from docsource and it won't come back, even if the extension sends it again. Your save on Instagram or X stays as it is"
    : `Delete these ${ids.length.toLocaleString()} posts for good? Their media is removed from docsource and they won't come back. Your saves on Instagram and X stay as they are`);
  if (!ok) return;
  ids.forEach((id) => state.deleted.add(id));
  if (state.openId && ids.includes(state.openId)) $("#detail").close();
  afterChange();
  try {
    await getJSON("/api/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids }) });
  } catch (e) {
    ids.forEach((id) => state.deleted.delete(id));
    afterChange();
    alert(`Couldn't delete (${e.message})`);
  }
}

// ---------- what the AI and you can do to a post (lib/actions.js does them) ----------
const capital = (t) => String(t || "").replace(/^\p{Ll}/u, (c) => c.toUpperCase());
function joinWords(words, last = "and") {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${last} ${words.at(-1)}`;
}
const quoted = (ws) => joinWords(ws.map((w) => `“${w}”`));

function describeAct(a) {
  switch (a.type) {
    case "list": return `add it to “${a.list}”${a.photos === "none" ? "" : a.photos === "all" ? " with its photos and videos" : " with its photos"}`;
    case "bin": return "move the post to the bin";
    case "tag": return [a.add?.length && `tag it ${quoted(a.add)}`, a.remove?.length && `take off the tag${a.remove.length > 1 ? "s" : ""} ${quoted(a.remove)}`].filter(Boolean).join(" and ");
    case "hide": return "hide it";
    case "show": return "keep it in the library";
    case "group": return a.name ? `put it in the group “${a.name}”` : "take it out of its group";
    case "display": return `show it as ${a.as === "media" ? "media" : "text"}`;
    default: return "";
  }
}
const describeActs = (acts) => joinWords(acts.map(describeAct).filter(Boolean));

// Rules run on Modal: the AI checks each post in the rule's categories against the post it came from
function ruleWhen(r) {
  const cats = r.categories?.length ? ` in ${joinWords(r.categories, "or")}` : "";
  return r.condition ? `the AI finds a post${cats} fits “${r.condition}”` : `the AI finds a post${cats} is like the one it came from`;
}
function awayMinutes() {
  const m = Number(state.settings?.away_minutes);
  return Number.isFinite(m) && m >= 0 ? m : 30;
}
const awayWords = (m) => (m >= 60 ? `${m / 60} ${m === 60 ? "hour" : "hours"}` : `${m} minutes`);
function ruleScope(rule) {
  const away = awayMinutes();
  const which = rule.categories?.length ? `posts in ${joinWords(rule.categories, "or")} that are like this one` : `posts that fit “${rule.condition}”`;
  return `The AI checks ${which}: new ones as they come in${away ? `, older ones at the first sync after you've been away ${awayWords(away)}` : ""}. Ones it isn't sure about are left as they are`;
}

const ruleName = (by) => state.rules.find((r) => `rule:${r.id}` === by)?.name;
const agentName = (by) => (String(by).startsWith("agent:") ? by.slice(6) : "");
const byWhom = (by) => (by === "you" || !by ? "you" : agentName(by) || `the rule “${ruleName(by) || "one you deleted"}”`);

// What actions need of a post (pipeline/rules.py snapshot sends the same)
function snapshotOf(it) {
  return {
    id: it.id, platform: it.platform, url: it.url, author: whoOf(it), title: it.ai?.title || titleOf(it),
    place: it.ai?.place || "", summary: it.ai?.summary || "", category: it.ai?.category || "", tags: it.ai?.tags || [],
    caption: String(it.text || "").slice(0, 700),
    media: allMedia(it).filter((m) => m.key).map((m) => ({ type: m.type, key: m.key, thumb: m.thumb, poster: m.poster })),
  };
}

const tagWord = (t) => String(t).replace(/\s+/g, " ").trim().toLowerCase().slice(0, 40);

async function changeTags(it, add, remove) {
  add = [...new Set(add.map(tagWord).filter(Boolean))];
  remove = [...new Set(remove.map(tagWord).filter(Boolean))];
  if (!add.length && !remove.length) return;
  const before = state.tags[it.id] ? { ...state.tags[it.id] } : null;
  const t = { add: [...(before?.add || [])], hide: [...(before?.hide || [])] };
  const ai = new Set((it.ai?.tags || []).map((x) => String(x).toLowerCase()));
  t.add = [...new Set([...t.add.filter((x) => !remove.includes(x)), ...add.filter((x) => !ai.has(x))])];
  t.hide = [...new Set([...t.hide.filter((x) => !add.includes(x)), ...remove.filter((x) => ai.has(x))])];
  state.tags[it.id] = t;
  delete it._hay;
  afterChange();
  try {
    await act({ op: "run", post: snapshotOf(it), actions: [{ type: "tag", add, remove }] });
  } catch (e) {
    if (before) state.tags[it.id] = before; else delete state.tags[it.id];
    delete it._hay;
    afterChange();
    alert(`Couldn't change the tags (${e.message})`);
  }
}

// While the plan is coming: the GPU on Modal can take a minute or two to start
function waitText(p) {
  const s = Math.round((Date.now() - (p.started || Date.now())) / 1000);
  return s < 8 ? "" : `Starting the AI on Modal, up to a couple of minutes the first time (${s}s)`;
}

async function askAI(it, instruction) {
  state.askDone = null;
  const mine = { id: it.id, instruction, busy: true, started: Date.now() };
  state.plan = mine;
  renderAsk(it);
  const still = () => state.plan === mine && state.openId === it.id;
  const tick = setInterval(() => {
    const msg = $("#ask-msg");
    if (still() && msg) msg.textContent = waitText(mine); else clearInterval(tick);
  }, 1000);
  try {
    let r = await postJSON("/api/instruct", { instruction, post: snapshotOf(it) });
    let misses = 0;
    while (r.pending && still()) {
      if (Date.now() - mine.started > 5 * 60e3) throw new Error("The AI on Modal didn't answer in 5 minutes. Try again");
      await new Promise((ok) => setTimeout(ok, 1500));
      try {
        r = await getJSON(`/api/instruct?call=${encodeURIComponent(r.pending)}`);
        misses = 0;
      } catch (e) {
        if (++misses >= 4) throw e; // a passing hiccup is asked again
      }
    }
    if (!still()) return;
    state.plan = { id: it.id, instruction, ...r };
  } catch (e) {
    if (!still()) return;
    state.plan = { id: it.id, instruction, error: e.message };
  } finally {
    clearInterval(tick);
  }
  renderAsk(it);
  $("#ask-out .plan [data-plan-do]")?.focus({ preventScroll: false });
}

async function doPlan(it) {
  const p = state.plan;
  if (!p || p.id !== it.id || !p.actions?.length) return;
  const learn = $("#plan-rule")?.checked;
  const rule = learn ? p.rule || { name: it.ai?.category, categories: [it.ai?.category], condition: "", check: "category" } : null;
  const btn = $("[data-plan-do]");
  btn.disabled = true;
  btn.textContent = "Doing it…";
  try {
    const r = await act({ op: "run", post: snapshotOf(it), actions: p.actions, rule, instruction: p.instruction });
    state.plan = null;
    state.askDone = { id: it.id, did: r.did || describeActs(p.actions), rule: !!r.rule };
    for (const x of state.items) if (x.id === it.id) delete x._hay;
    afterChange();
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "Do it";
    $("#ask-msg").textContent = `Couldn't do it (${e.message})`;
  }
}

// The bin: posts wait there until you empty it (or restore them)
async function binPosts(ids) {
  const before = { ...state.bin };
  for (const id of ids) state.bin[id] = { at: Date.now(), by: "you" };
  afterChange();
  try {
    await act({ op: "bin", ids });
  } catch (e) {
    state.bin = before;
    afterChange();
    alert(`Couldn't move to the bin (${e.message})`);
  }
}

async function restorePosts(ids, quiet = false) {
  const before = { ...state.bin };
  for (const id of ids) delete state.bin[id];
  if (!quiet) afterChange();
  try {
    await act({ op: "restore", ids });
  } catch (e) {
    state.bin = before;
    afterChange();
    alert(`Couldn't restore (${e.message})`);
    throw e;
  }
}

async function emptyBin(ids) {
  const n = ids.length;
  if (!confirm(`Delete ${n === 1 ? "this post" : `these ${n.toLocaleString()} posts`} for good? Their media is removed from docsource and they won't come back. Lists keep their own copies of photos, and your saves on Instagram and X stay as they are`)) return;
  const before = { ...state.bin };
  for (const id of ids) { state.deleted.add(id); delete state.bin[id]; }
  if (state.openId && ids.includes(state.openId)) $("#detail").close();
  afterChange();
  try {
    await act({ op: "empty", ids });
  } catch (e) {
    for (const id of ids) state.deleted.delete(id);
    state.bin = before;
    afterChange();
    alert(`Couldn't delete (${e.message})`);
  }
}

// The post's Keep in menu: a place, a new group or the bin
async function movePost(id, to) {
  if (to === "bin") return binPosts([id]);
  try {
    if (state.bin[id]) await restorePosts([id], true);
  } catch { return; }
  setPlace([id], to);
}

async function removeEntry(listId, entryId) {
  const list = state.lists[listId];
  const e = list?.entries.find((x) => x.id === entryId);
  if (!e || !confirm(`Remove “${e.title}” from ${list.name}? The photos kept with it are removed too`)) return;
  try {
    await act({ op: "unlist", list: listId, entry: entryId });
    afterChange();
  } catch (err) {
    alert(`Couldn't remove it (${err.message})`);
  }
}

async function dropList(listId) {
  const list = state.lists[listId];
  if (!list || !confirm(`Delete the list ${list.name} and its ${list.entries.length} ${list.entries.length === 1 ? "entry" : "entries"}? The photos kept with them are removed too. The posts they came from aren't touched`)) return;
  try {
    await act({ op: "drop-list", list: listId });
    state.view = "library";
    apply();
  } catch (err) {
    alert(`Couldn't delete the list (${err.message})`);
  }
}

// ---------- since your last visit ----------
function seenAt() { try { return Number(localStorage.getItem("seen")) || 0; } catch { return Date.now(); } }
function markSeen() { try { localStorage.setItem("seen", String(Date.now())); } catch { /* private mode */ } }

function summarize(evs) {
  const parts = [];
  const lists = new Map();
  for (const e of evs) if (e.list) (lists.get(e.list) || lists.set(e.list, []).get(e.list)).push(e.entry || e.title || "an entry");
  for (const [name, titles] of lists) {
    const shown = titles.slice(0, 3).map((t) => `“${t}”`);
    parts.push(`added ${joinWords(titles.length > 3 ? [...shown, `${titles.length - 3} more`] : shown)} to ${name}`);
  }
  const binned = evs.filter((e) => e.bin).length;
  if (binned) parts.push(`moved ${binned === 1 ? (evs.length === 1 ? "the post" : "1 post") : `${binned === evs.length ? "the" : ""} ${binned} posts`.trim()} to the bin`);
  const other = evs.filter((e) => !e.list && !e.bin);
  if (other.length) parts.push(`${other[0].did}${other.length > 1 ? ` (${other.length} posts)` : ""}`);
  return capital(joinWords(parts));
}

function renderNotice() {
  const el = $("#notice");
  const seen = seenAt();
  if (!seen) { markSeen(); el.hidden = true; return; }
  const fresh = state.activity.filter((e) => /^(rule|agent):/.test(e.by) && e.at > seen);
  const agents = fresh.some((e) => agentName(e.by));
  if (!fresh.length) { el.hidden = true; return; }
  const byRule = new Map();
  for (const e of fresh) (byRule.get(e.by) || byRule.set(e.by, []).get(e.by)).push(e);
  const binned = fresh.some((e) => e.bin && state.bin[e.post]);
  el.innerHTML = `<div><h2>Since your last visit, ${agents ? `${fresh.length.toLocaleString()} ${fresh.length === 1 ? "change was" : "changes were"} made for you` : `your rules sorted ${fresh.length.toLocaleString()} new ${fresh.length === 1 ? "post" : "posts"}`}</h2>
    <ul>${[...byRule].map(([by, evs]) => `<li><strong>${esc(ruleName(by) || agentName(by) || "A rule you deleted")}</strong>: ${esc(summarize(evs))}</li>`).join("")}</ul>
    ${binned ? `<p class="why">Posts in the bin wait there until you empty it</p>` : ""}</div>
    <div class="row"><button class="btn" type="button" data-panel="activity">See each one</button>
    ${binned ? `<button class="btn" type="button" data-goto-view="bin">Open the bin</button>` : ""}
    <button class="linkish" type="button" data-notice-ok>Got it</button></div>`;
  el.hidden = false;
}

// ---------- panels: what was done, and the rules ----------
function when(ms) {
  const d = new Date(ms), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function openPanel(kind) {
  closeMenu();
  state.panel = kind;
  renderPanel();
  const dlg = $("#panel");
  if (!dlg.open) dlg.showModal();
  if (kind === "activity") { markSeen(); renderNotice(); }
  if (kind === "agents") loadAgents();
}

// ---------- agents and sources ----------
async function loadAgents() {
  try { state.agents = await getJSON("/api/agents"); } catch (e) { state.agents = { error: e.message }; }
  if (state.panel === "agents") renderPanel();
}

const MAY = { "read,write": "Reads and makes changes", read: "Only reads", docs: "Only sends documents in" };

function agentsHTML() {
  const a = state.agents;
  if (!a) return "<p>Loading…</p>";
  if (a.error) return `<p>Couldn't load this (${esc(a.error)})</p>`;
  const copy = (text, label) => `<div class="copy"><code>${esc(text)}</code><button class="btn" type="button" data-copy="${esc(text)}" aria-label="Copy ${label}">Copy</button></div>`;
  const nt = a.sources.notion, gd = a.sources.drive;
  const failed = Object.values(state.status?.docs_failed || {});
  const seen = (s) => (s.updated_at ? `, last checked ${ago(s.updated_at)}` : "");
  return `<section><h3>Connect an agent</h3>
      <p>Claude and other AI apps can search and read your library, and add to it if you allow it. Add this address as a custom connector (an MCP server) in the app: it sends you back here to sign in and choose what it may do</p>
      ${copy(a.address, "the address")}
      <details><summary>Claude Code</summary><p>Run this, then /mcp to sign in</p>${copy(`claude mcp add --transport http docsource ${a.address}`, "the command")}</details>
    </section>
    <section><h3>Connected</h3>
      ${a.agents.length ? `<ol class="rules">${a.agents.map((c) => `<li><div class="rule-top"><p class="t">${esc(c.name)}</p><button class="linkish danger" type="button" data-revoke="${esc(c.id)}">Disconnect</button></div>
        <p class="d">${MAY[c.scopes.join()] || esc(c.scopes.join(", "))}. ${c.used_at ? `Last used ${ago(c.used_at / 1000)}` : "Not used yet"}</p></li>`).join("")}</ol>` : "<p>Nothing yet</p>"}
      ${state.newToken ? `<div class="token"><p><b>Copy this token now</b>, it isn't shown again. Anyone who has it can do what you allowed</p>${copy(state.newToken, "the token")}</div>` : ""}
      <details><summary>Make a token, for the Drive script or an app that can't sign in</summary>
        <form id="token-form"><label class="field"><span>What it's for</span><input name="name" maxlength="60" placeholder="Drive script" required></label>
          <fieldset><legend>It may</legend>
            <label class="check"><input type="radio" name="may" value="docs" checked><span>Only send documents in, for the Drive script</span></label>
            <label class="check"><input type="radio" name="may" value="read"><span>Only read</span></label>
            <label class="check"><input type="radio" name="may" value="read write"><span>Read and make changes</span></label></fieldset>
          <button class="btn" type="submit">Make the token</button></form></details>
    </section>
    <section><h3>Web pages</h3>
      <p>Articles are kept as their text. For a whole site, a course or a tool, you get the link with a note on what it is</p>
      <details><summary>From this laptop</summary><p>Press <b>Save this page</b> in the docsource extension, or paste any link in <b>Add</b></p></details>
      <details><summary>From an Android phone</summary><ol class="steps"><li>Open this site in Chrome on the phone and sign in</li>
        <li>In Chrome's ⋮ menu, choose Add to Home screen, then Install</li><li>On any page, tap Share and pick docsource</li></ol></details>
      <details><summary>From an iPhone</summary><ol class="steps"><li>Open this site in Safari and sign in</li>
        <li>In the Shortcuts app, make a shortcut that shows in the share sheet and takes URLs</li>
        <li>Give it one action, Open URLs, with <code>${esc(location.origin)}/share?url=</code> followed by the Shortcut Input</li><li>On any page, tap Share and pick your shortcut</li></ol></details>
    </section>
    <section><h3>Notion</h3>
      ${nt ? `<p>${nt.docs.toLocaleString()} ${nt.docs === 1 ? "page" : "pages"} read${seen(nt)}${nt.error ? `. The last check stopped: ${/^401/.test(nt.error) ? "Notion turned the token down, so it has expired or was removed. Make a new one" : esc(nt.error)}` : ""}</p>` : "<p>Not connected</p>"}
      <details${nt && !nt.error ? "" : " open"}><summary>${nt ? "Change the token" : "Set it up"}</summary>
        <p>With a personal access token, docsource reads every page you can open in that workspace, new ones included. It only reads, and never changes anything in Notion</p>
        <ol class="steps"><li>In <a href="https://www.notion.so/developers/tokens" target="_blank" rel="noopener">Notion's personal access tokens</a>, make a new token. Reading content is the only thing it has to be able to do</li>
        <li>Choose the longest expiry, and note the date: after it, no more edits come in until you make a new one</li>
        <li>Copy it and <a href="https://github.com/govindplal/docsource/settings/secrets/actions" target="_blank" rel="noopener">save it as a secret on GitHub</a> named <code>NOTION_TOKEN</code></li>
        <li>The next sync starts bringing your pages in, and edits follow every hour</li></ol>
        <p>To share only some pages, use the token of an internal connection instead, and choose its pages in Notion</p></details>
    </section>
    <section><h3>Google Drive</h3>
      ${gd ? `<p>${gd.docs.toLocaleString()} ${gd.docs === 1 ? "file" : "files"} read${seen(gd)}</p>` : "<p>Not connected</p>"}
      <details${gd ? "" : " open"}><summary>${gd ? "How it's set up" : "Set it up"}</summary>
        <p>A small script in your own Google account sends every Google Doc, Sheet and Slides file you own, and PDFs, Word files and the like from a Drive folder named “docsource”. It can only read your Drive</p>
        <ol class="steps"><li>Make a token above that may only send documents in</li>
        <li>At <a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">script.google.com</a>, paste <a href="https://github.com/govindplal/docsource/blob/main/tools/drive-sync.gs" target="_blank" rel="noopener">this script</a> in place of what's there</li>
        <li>In its Project Settings, tick “Show appsscript.json”, and paste <a href="https://github.com/govindplal/docsource/blob/main/tools/drive-sync.appsscript.json" target="_blank" rel="noopener">this</a> into that file: it keeps the script to reading</li>
        <li>Under Script Properties there, add <code>TOKEN</code> with the token</li>
        <li>Choose the function <code>start</code>, run it and allow it. It then runs every hour</li></ol></details>
    </section>
    ${failed.length ? `<section><h3>Couldn't be read</h3><ul class="failed">${failed.slice(-20).reverse().map((f) => `<li>${esc(f.title || "A file")}: ${esc(f.why)}</li>`).join("")}</ul></section>` : ""}`;
}

async function agentsPost(body) {
  try {
    const r = await postJSON("/api/agents", body);
    state.agents.agents = r.agents;
    if (r.token) state.newToken = r.token;
  } catch (e) {
    alert(`That didn't work (${e.message})`);
  }
  renderPanel();
  if (state.newToken && body.scopes) $(".token")?.scrollIntoView({ block: "center" });
}

function renderPanel() {
  const body = $("#panel-body");
  if (state.panel === "agents") {
    $("#panel-title").textContent = "Agents and sources";
    body.innerHTML = agentsHTML();
  } else if (state.panel === "activity") {
    $("#panel-title").textContent = "What was done";
    const evs = [...state.activity].reverse();
    body.innerHTML = !evs.length ? `<p>Nothing yet. What you tell the AI to do, and what your rules do to new posts, shows up here</p>`
      : `<p>Newest first: what you told the AI to do, and what your rules did to new posts in a sync</p><ol class="feed">${evs.map((e) => {
        const it = state.byId.get(e.post);
        const title = e.entry || e.title || (it ? titleOf(it) : "A post");
        const who = e.by === "you" ? "You" : ruleName(e.by) || agentName(e.by) || "A rule you deleted";
        const open = it && !state.deleted.has(it.id) && !/^\d+ posts$/.test(e.title || "") ? `<a href="#p/${encodeURIComponent(it.id)}" data-close-panel>Open</a>` : "<span></span>";
        return `<li><span class="when">${when(e.at)}</span><div><p class="t">${esc(title)}</p><p class="d">${esc(who)}: ${esc(e.did)}</p></div>${open}</li>`;
      }).join("")}</ol>`;
  } else if (state.panel === "rules") {
    $("#panel-title").textContent = "Rules the AI learned";
    const uses = new Map();
    for (const e of state.activity) uses.set(e.by, (uses.get(e.by) || 0) + 1);
    const rules = [...state.rules].reverse();
    body.innerHTML = !rules.length
      ? `<p>No rules yet. Open a post, tell the AI what to do with it, and keep “Do the same to posts like it” ticked: the AI then does it to posts of the same kind, new ones as they come in and older ones once you've been away</p>`
      : `<p>The AI on Modal checks each post against the post a rule came from: when it's the same kind, the rule is done to it; when it's not, or the AI isn't sure, it's left as it is. It runs after each sync: new posts are checked a few times a day, older posts at the first sync after you've been away</p>
        <div class="row"><span id="away-label">Do rules to older posts once I've been away</span><button class="pick boxed" id="away-pick" type="button" aria-haspopup="menu" aria-expanded="false" aria-labelledby="away-label away-pick"><span>${esc(awayMinutes() ? awayWords(awayMinutes()) : "never")}</span>${CHEVRON}</button></div>
        <ol class="rules">${rules.map((r) => {
        const n = uses.get(`rule:${r.id}`) || 0;
        const st = state.ruleState[r.id] || {};
        const older = st.backfill === "done"
          ? `Older posts: checked ${(st.older_checked || 0).toLocaleString()} on ${day(st.backfill_at)}, done to ${(st.older_matched || 0).toLocaleString()}${st.older_unsure ? `, ${st.older_unsure.toLocaleString()} left as the AI wasn't sure` : ""}`
          : awayMinutes() ? `Older posts: at the first sync after you've been away ${awayWords(awayMinutes())}` : "Older posts: left as they are";
        return `<li><div class="rule-top"><p class="t">${esc(r.name)}</p>
          <label class="switch"><input type="checkbox" data-rule-toggle="${esc(r.id)}"${r.enabled ? " checked" : ""}><span>${r.enabled ? "On" : "Off"}</span></label></div>
          <p class="d">When <b>${esc(ruleWhen(r))}</b>, it will <b>${esc(describeActs(r.actions))}</b></p>
          <p class="d">${esc(older)}. ${n ? `Done ${n} ${n === 1 ? "time" : "times"} lately` : "Not used yet"}</p>
          <p class="d">Learned ${day(r.created_at / 1000)}${r.instruction ? ` from “${esc(r.instruction)}”` : ""}</p>
          <button class="linkish danger" type="button" data-rule-delete="${esc(r.id)}">Delete this rule</button></li>`;
      }).join("")}</ol>`;
  }
}

async function setRule(id, change) {
  try {
    await act({ op: "rule", rule: id, ...change });
  } catch (e) {
    alert(`Couldn't change the rule (${e.message})`);
  }
  renderPanel();
}

// ---------- theme: System, Light or Dark ----------
const THEME_COLOR = { light: "#E8EBEE", dark: "#1D2024" };
function themeChoice() {
  try { const t = localStorage.getItem("theme"); return t === "light" || t === "dark" ? t : "system"; } catch { return "system"; }
}
function setTheme(t) {
  try { if (t === "system") localStorage.removeItem("theme"); else localStorage.setItem("theme", t); } catch { /* private mode */ }
  if (t === "system") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  paintThemeColor(t);
}
function paintThemeColor(t = themeChoice()) {
  const [light, dark] = document.querySelectorAll('meta[name="theme-color"]');
  if (light) light.content = t === "dark" ? THEME_COLOR.dark : THEME_COLOR.light;
  if (dark) dark.content = t === "light" ? THEME_COLOR.light : THEME_COLOR.dark;
}

function openMoreMenu(b) {
  const t = themeChoice();
  openMenu(b, [
    { label: "What was done", value: "activity", n: state.activity.length || null },
    { label: "Rules the AI learned", value: "rules", n: state.rules.length || null },
    { label: "Agents and sources", value: "agents" },
    { head: "Theme" },
    { label: "System", value: "theme:system", on: t === "system" },
    { label: "Light", value: "theme:light", on: t === "light" },
    { label: "Dark", value: "theme:dark", on: t === "dark" },
  ], (v) => (v.startsWith("theme:") ? setTheme(v.slice(6)) : openPanel(v)));
}

// Redraw after a choice: the open post or entry in place, the grid when it closes
function afterChange() {
  if (state.openEntry && $("#detail").open) {
    const { listId, id } = state.openEntry;
    const e = state.lists[listId]?.entries.find((x) => x.id === id);
    state.dirty = true;
    if (e) renderEntry(listId, e); else $("#detail").close();
    return;
  }
  const open = state.openId && state.byId.get(state.openId);
  if (open && $("#detail").open) {
    state.dirty = true;
    const y = $("#reader").scrollTop; // stay where you were reading
    renderDetail(open);
    $("#reader").scrollTop = y;
  } else {
    apply();
  }
}

// ---------- add ----------
function openAdd() {
  $("#add-msg").textContent = "";
  $("#add-msg").className = "add-msg";
  $("#add").showModal();
  $("#add textarea").focus();
}

async function submitAdd(e) {
  e.preventDefault();
  const form = $("#add-form");
  const data = new FormData(form);
  const msg = $("#add-msg");
  const hasLinks = String(data.get("links") || "").trim();
  if (!hasLinks && !form.file.files.length && !form.doc.files.length) {
    msg.textContent = "Paste a link or choose a file first";
    msg.className = "add-msg err";
    return;
  }
  const btn = $("#add-submit");
  btn.disabled = true;
  msg.className = "add-msg";
  msg.textContent = "Adding…";
  try {
    const r = await getJSON("/api/add", { method: "POST", body: data });
    form.reset();
    msg.textContent = r.dispatched ?
      "Added, and a sync has started: it shows up here in a few minutes" :
      "Added: it comes in on the next sync, within the hour";
    refreshMeta();
  } catch (err) {
    msg.textContent = `Couldn't add (${err.message})`;
    msg.className = "add-msg err";
  } finally {
    btn.disabled = false;
  }
}

// ---------- wiring ----------
document.addEventListener("click", (e) => {
  const tile = e.target.closest("a.tile");
  if (tile) {
    state.seek = tile.dataset.seekM != null || tile.dataset.seekT != null
      ? { id: decodeURIComponent(tile.hash.slice(3)), m: tile.dataset.seekM ?? null, t: tile.dataset.seekT != null ? Number(tile.dataset.seekT) : null }
      : null;
  }
  const goto = e.target.closest("[data-goto-view]");
  if (goto) {
    state.view = goto.dataset.gotoView;
    state.cat = "all";
    state.tag = "all";
    apply();
    window.scrollTo(0, 0);
    return;
  }
  if (e.target.closest("#place") && state.openId) {
    const id = state.openId;
    return openMenu(e.target.closest("#place"), placeItems(placeOf(state.byId.get(id)), true), (to) => movePost(id, to));
  }
  const it = state.openId && state.byId.get(state.openId);
  if (e.target.closest("[data-restore]") && it) return restorePosts([it.id]).catch(() => {});
  const untag = e.target.closest("[data-tag-remove]");
  if (untag && it) return changeTags(it, [], [untag.dataset.tagRemove]);
  const tagged = e.target.closest("[data-tag-filter]");
  if (tagged && it) {
    state.view = placeOf(it) || "library";
    state.tag = tagged.dataset.tagFilter.toLowerCase();
    state.cat = "all";
    $("#detail").close();
    apply();
    window.scrollTo(0, 0);
    return;
  }
  if (e.target.closest("[data-plan-do]") && it) return doPlan(it);
  if (e.target.closest("[data-plan-cancel]") && it) { state.plan = null; return renderAsk(it); }
  if (e.target.closest("[data-unlist]") && state.openEntry) return removeEntry(state.openEntry.listId, state.openEntry.id);
  const panel = e.target.closest("[data-panel]");
  if (panel) return openPanel(panel.dataset.panel);
  if (e.target.closest("[data-notice-ok]")) { markSeen(); return renderNotice(); }
  if (e.target.closest("[data-close-panel]")) $("#panel").close();
  if (e.target.closest("[data-doc-rest]") && it) return showDocText(it, true);
  const copyBtn = e.target.closest("[data-copy]");
  if (copyBtn) {
    navigator.clipboard.writeText(copyBtn.dataset.copy).then(() => { copyBtn.textContent = "Copied"; }, () => { copyBtn.textContent = "Select it instead"; });
    return;
  }
  const revoke = e.target.closest("[data-revoke]");
  if (revoke) {
    const c = state.agents?.agents.find((x) => x.id === revoke.dataset.revoke);
    if (c && confirm(`Disconnect ${c.name}? It can't use docsource any more, until you connect it again`)) agentsPost({ revoke: c.id });
    return;
  }
  const dropRule = e.target.closest("[data-rule-delete]");
  if (dropRule) {
    const r = state.rules.find((x) => x.id === dropRule.dataset.ruleDelete);
    if (r && confirm(`Delete the rule “${r.name}”? New posts won't get it any more. What it already did stays`)) setRule(r.id, { remove: true });
    return;
  }
  if (e.target.closest("#bulk-restore")) return restorePosts(state.list.map((x) => x.id)).catch(() => {});
  if (e.target.closest("#bulk-drop-list")) return dropList(state.view.slice(5));
  const chip = e.target.closest(".chip[data-f]");
  if (chip) {
    const f = chip.dataset.f;
    state[f] = chip.dataset.v;
    document.querySelectorAll(`.chip[data-f="${f}"]`).forEach((c) => c.setAttribute("aria-pressed", String(c === chip)));
    apply();
    return;
  }
  if (e.target.closest("[data-open-add]")) return openAdd();
  const back = e.target.closest("[data-place]");
  if (back && state.openId) return setPlace([state.openId], back.dataset.place);
  if (e.target.closest("[data-delete]") && state.openId) return deletePosts([state.openId]);
  if (e.target.closest("#bulk-delete")) {
    const ids = state.list.map((x) => x.id);
    return state.view === "bin" ? emptyBin(ids) : deletePosts(ids);
  }
  const show = e.target.closest("[data-show]");
  if (show && state.openId) return setDisplay(state.openId, show.dataset.show);
  const reveal = e.target.closest("[data-reveal]");
  if (reveal) {
    const stage = $("#stage");
    stage.classList.toggle("open");
    reveal.textContent = reveal.textContent.replace(/^(Show|Hide)/, stage.classList.contains("open") ? "Hide" : "Show");
    if (stage.classList.contains("open")) stage.scrollIntoView({ block: "nearest" });
  }
});

$("#add-open").addEventListener("click", openAdd);
$("#add-cancel").addEventListener("click", () => $("#add").close());
$("#add-form").addEventListener("submit", submitAdd);
$("#close").addEventListener("click", () => $("#detail").close());
$("#panel-close").addEventListener("click", () => $("#panel").close());
$("#panel").addEventListener("close", () => { state.newToken = null; state.agents = null; });
$("#panel").addEventListener("submit", (e) => {
  if (e.target.id !== "token-form") return;
  e.preventDefault();
  const f = new FormData(e.target);
  agentsPost({ name: f.get("name"), scopes: String(f.get("may")).split(" ") });
});
$("#panel").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$("#panel").addEventListener("click", (e) => {
  const b = e.target.closest("#away-pick");
  if (!b) return;
  const now = awayMinutes();
  openMenu(b, [15, 30, 60, 180].map((m) => ({ label: awayWords(m), value: m, on: now === m }))
    .concat([{ sep: true }, { label: "Never: leave older posts as they are", value: 0, on: now === 0 }]), async (m) => {
    try { await act({ op: "settings", away_minutes: m }); } catch (err) { alert(`Couldn't change it (${err.message})`); }
    renderPanel();
  });
});
$("#panel").addEventListener("change", (e) => {
  const t = e.target.closest("[data-rule-toggle]");
  if (t) setRule(t.dataset.ruleToggle, { enabled: t.checked });
});
$("#view").addEventListener("click", (e) => openViewMenu(e.currentTarget));
$("#cat").addEventListener("click", (e) => openCatMenu(e.currentTarget));
$("#tag").addEventListener("click", (e) => openTagMenu(e.currentTarget));
$("#more-open").addEventListener("click", (e) => openMoreMenu(e.currentTarget));
$("#more-open").dataset.align = "end";
$("#bulk-move").addEventListener("click", (e) => {
  const ids = state.list.map((x) => x.id);
  openMenu(e.currentTarget, placeItems(state.view), (to) => (to === "bin" ? binPosts(ids) : setPlace(ids, to)));
});
$("#prev").addEventListener("click", () => step(-1));
$("#next").addEventListener("click", () => step(1));
$("#detail").addEventListener("close", closeDetail);
$("#detail").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
window.addEventListener("hashchange", openFromHash);

let qTimer, searchTimer, searchSeq = 0;
function setQuery(value, now = false) {
  clearTimeout(qTimer);
  clearTimeout(searchTimer);
  qTimer = setTimeout(() => {
    state.qRaw = value;
    state.q = value.toLowerCase();
    if (state.found?.q !== value) state.found = null;
    apply();
  }, now ? 0 : 140);
  const seq = ++searchSeq;
  if (value.length < 2) return;
  searchTimer = setTimeout(async () => {
    try {
      const r = await getJSON(`/api/search?q=${encodeURIComponent(value)}`);
      if (seq !== searchSeq || !Array.isArray(r.results)) return;
      state.found = {
        q: value,
        order: new Map(r.results.map((x, i) => [x.id, i])),
        why: new Map(r.results.map((x) => [x.id, x.why || []])),
      };
      state.qRaw = value;
      state.q = value.toLowerCase();
      apply();
    } catch { /* the words found in the browser stay */ }
  }, now ? 0 : 380);
}
$("#q").addEventListener("input", (e) => setQuery(e.target.value.trim()));
$("#q").addEventListener("keydown", (e) => { if (e.key === "Enter") setQuery(e.target.value.trim(), true); });

document.addEventListener("keydown", (e) => {
  if (menu.button) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  if (e.key === "/" && !typing && !$("#detail").open) { e.preventDefault(); $("#q").focus(); }
  if ($("#detail").open && !typing && e.target.tagName !== "VIDEO") {
    if (e.key === "ArrowRight") step(1);
    if (e.key === "ArrowLeft") step(-1);
  }
});

let resizeTimer, lastCols = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (columnCount() !== lastCols) { lastCols = columnCount(); apply(); } }, 150);
});

new IntersectionObserver((entries) => {
  if (entries.some((en) => en.isIntersecting) && state.rendered < state.list.length) renderMore();
}, { rootMargin: "1200px" }).observe($("#more"));

if (window.innerWidth < 720) $("#q").placeholder = "Search";
lastCols = columnCount();
paintThemeColor();
load().then(here);
setInterval(refreshMeta, 30_000);

// The post's tags and the AI panel
$("#reader").addEventListener("submit", (e) => {
  const it = state.openId && state.byId.get(state.openId);
  if (!it) return;
  if (e.target.id === "tag-add") {
    e.preventDefault();
    const input = e.target.querySelector("input");
    const add = input.value.split(",").map((t) => t.trim()).filter(Boolean);
    if (add.length) changeTags(it, add, []);
    return;
  }
  if (e.target.id === "ask-form") {
    e.preventDefault();
    const text = $("#ask-text").value.trim();
    if (text) askAI(it, text);
  }
});
// Start the GPU on Modal while you type, so the plan is quick (once every few minutes at most)
let warmedAt = 0;
$("#reader").addEventListener("focusin", (e) => {
  if (e.target.id !== "ask-text" || Date.now() - warmedAt < 4 * 60e3) return;
  warmedAt = Date.now();
  postJSON("/api/instruct", { warm: true }).catch(() => {});
});

// You're here: the rules job waits until you've been away to do older posts
let touchedAt = Date.now(), hereAt = 0;
for (const ev of ["pointerdown", "keydown", "scroll", "touchstart"]) addEventListener(ev, () => { touchedAt = Date.now(); }, { passive: true });
function here() {
  if (Date.now() - touchedAt > 5 * 60e3 || Date.now() - hereAt < 4 * 60e3) return;
  hereAt = Date.now();
  postJSON("/api/act", { op: "here" }).catch(() => {});
}
setInterval(here, 60e3);

$("#reader").addEventListener("keydown", (e) => {
  // Enter plans it; Shift+Enter starts a new line
  if (e.target.id === "ask-text" && e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    e.target.form.requestSubmit();
  }
});
