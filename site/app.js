// docsource front end: loads the library from /api, lays it out, opens posts.

import { chatSetup, describe, isQuestion, makeChat } from "./chat.js";
import { byDay, dayName, dayStart, PLAIN } from "./days.js";
import { makeDoing } from "./doing.js";
import { arrived, boneGrid, bones, esc } from "./loading.js";
import { makeMemory } from "./memory.js";
import { makeYours } from "./yours.js";

const $ = (s, el = document) => el.querySelector(s);
const state = {
  items: [], partial: false, byId: new Map(), // partial: only the newest are here yet
  overrides: {}, keep: {}, notSaved: new Set(), status: {},
  at: "home", // Home, or the library
  src: "all", type: "all", q: "", cat: "all", tag: "all", view: "library", unread: "", groups: {}, deleted: new Set(),
  opened: new Set(), read: new Set(), // what you ever opened (site/doing.js), and that as it was when you chose Unread, so one you open now stays
  tags: {}, // your tags: id → { add: [yours], hide: [the sorted ones you removed] }
  bin: {}, // posts waiting in the bin: id → { at, by }
  mediaGone: new Set(), // posts kept as text whose pictures and videos you deleted from the bin
  lists: {}, // your lists: id → { name, entries: [{ id, from, title, place, note, photos }] }
  rules: [], // what the AI learned from your instructions
  activity: [], // what you and the rules did, newest last
  ruleState: {}, // per rule: whether older posts are done, how many were checked
  settings: {}, // away_minutes: how long you're away before rules do older posts
  plan: null, askDone: null, // the AI's plan for the open post, and what was just done
  connections: {}, // "idA|idB" → { kept, no, n }: what you said goes together, and how often you followed it
  near: new Map(), // id → what the search index finds close to it in meaning
  picked: null, // the posts you picked in the grid, while you're picking
  list: [], tiles: new Map(), more: false, depth: 0, openId: null, openEntry: null, dirty: false, places: new Map(),
  build: null, hashOf: null, panel: null,
  found: null, // the search index's answer for the current words: { q, order: id → rank, why: id → reasons }
  only: "", onlyIds: null, // the saves the chat counted: how they were found (functions/api/find.js), and their ids
  seek: null, // where to open the next post: { id, m (which video or picture), t (seconds) }
};
const PAGE = 40;
const FIRST = 3e5; // this much of the library, about the newest 100, is enough to start with
const PLATFORM = { x: "X", ig: "Instagram", nt: "Notion", gd: "Google Drive", up: "Uploaded", nb: "Notes", wb: "Web" };
const DOCS = ["nt", "gd", "up", "nb"]; // where documents come from
const isDoc = (it) => !!it.doc;
// A saved web page is an article (its text) or a site (a link and a note): the AI's choice, or yours
const isSite = (it) => it.platform === "wb" && ({ media: "site", content: "article" }[state.overrides[it.id]] || it.doc.web) === "site";

// ---------- helpers ----------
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
  const some = (n, what) => `${n} ${what}${n === 1 ? "" : "s"} ago`;
  if (d < 3600) return some(Math.round(d / 60), "minute");
  if (d < 86400 * 2) return some(Math.round(d / 3600), "hour");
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

// Its pictures and videos were deleted from the bin: at once here, from the library's file at the next sync
const mediaGone = (it) => state.mediaGone.has(it.id) || (it.media?.length > 0 && it.media.every((m) => !m.key));
// A post kept as text has its pictures and videos in the bin, until you empty it or show it as media again.
// Not when the AI only read the caption or wrote no notes, nor pictures you added yourself: there's no other copy
// (pipeline/search.py media_binned is the same)
function mediaBinned(it) {
  return displayOf(it) === "content" && !mediaGone(it) && !!it.ai?.content && it.ai.step !== "caption" && it.platform !== "up" && ![null, "bin"].includes(placeOf(it));
}
const mediaNoun = (it) => (hasVideo(it) ? "video" : allMedia(it).length > 1 ? "images" : "image");

function displayOf(it) {
  if (it.status !== "ok") return "gone";
  if (!allMedia(it).length) return "text";
  if (mediaGone(it)) return "content"; // the text is all there is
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

// Without what's said and shown in it, when its pictures and videos are in the bin or it's hidden (lib/search.js MEDIA_COUNTS)
function haystack(it) {
  const quiet = mediaGone(it) || mediaBinned(it) || !!state.bin[it.id] || isHidden(it);
  if (it._hay && it._quiet === quiet) return it._hay;
  it._quiet = quiet;
  const ai = it.ai || {};
  it._hay = [
    it.text, it.quote?.text, it.quote?.author?.handle, it.article?.title, it.article?.text,
    it.author?.handle, it.author?.name, it.location, it.doc?.title, it.doc?.path, ai.title, ai.summary, ai.content,
    ...(quiet ? [] : [ai.transcript, ai.on_screen_text]), ai.kind, ai.category, ai.place, ...tagsOf(it), ...(ai.links || []),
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

// Archived ones leave Home and the library, and a search still finds them
const ARCHIVE = "group:Archive";
const inView = (it, view = state.view) => (view === "bin:media" ? mediaBinned(it) : placeOf(it) === view || (view === "library" && !!state.q && placeOf(it) === ARCHIVE));

const groupNames = () => [...new Set(Object.values(state.groups))].filter((g) => g !== "Archive").sort((a, b) => a.localeCompare(b));

function matches(it) {
  if (state.only) { // hidden and binned ones only when they were counted too
    const place = placeOf(it);
    return !!state.onlyIds?.has(it.id) && !!place && (state.only.includes("include_hidden") || !["bin", "hidden"].includes(place));
  }
  if (!inView(it)) return false;
  if (state.unread && state.read.has(it.id)) return false;
  if (state.cat !== "all" && categoryOf(it) !== (state.cat === "none" ? "" : state.cat)) return false;
  if (state.tag !== "all" && !hasTag(it, state.tag)) return false;
  if (state.src === "docs" ? !DOCS.includes(it.platform) : state.src !== "all" && it.platform !== state.src) return false;
  const d = displayOf(it);
  if ((state.type === "video" || state.type === "image") && mediaGone(it)) return false;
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
async function answer(url, opts) {
  const r = await fetch(url, { cache: "no-store", ...opts });
  if (r.status === 401) { location.reload(); throw new Error("signed out"); }
  if (!r.ok) {
    const said = await r.json().then((d) => d.error).catch(() => null);
    throw new Error(said || `${url} answered ${r.status}`);
  }
  return r;
}
const getJSON = async (url, opts) => (await answer(url, opts)).json();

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
  state.mediaGone = new Set(meta.media_gone || []);
  absorb({ tags: meta.tags || {}, bin: { ids: meta.bin || {} }, lists: { lists: meta.lists || {} },
    connections: { pairs: meta.connections || {} }, rules: { rules: meta.rules || [] }, activity: { events: meta.activity || [] }, settings: meta.settings || {} });
  state.ruleState = meta.rule_state || {};
  state.memory = meta.memory; // lines about you that wait for you
  state.modal = meta.modal ?? true; // whether rules can run
  state.me = meta.me || { owner: true }; // whose library this is: the owner's, or someone they let in
  state.chat = meta.chat; // { free, claude: { ready, problem } }, claude null when it isn't on Modal
  chat.sync();
}

// What a change sent back: the files it rewrote
function absorb(changed = {}) {
  if (changed.tags) {
    state.tags = changed.tags;
    for (const it of state.items) delete it._hay;
  }
  if (changed.bin) state.bin = changed.bin.ids || {};
  if (changed.connections) state.connections = changed.connections.pairs || {};
  if (changed.lists) state.lists = changed.lists.lists || {};
  if (changed.rules) state.rules = changed.rules.rules || [];
  if (changed.activity) state.activity = (changed.activity.events || []).slice(-200);
  if (changed.keep) state.keep = changed.keep;
  if (changed.groups) state.groups = changed.groups;
  if (changed.overrides) state.overrides = changed.overrides;
  if (changed.settings) state.settings = changed.settings;
}

// Your choices as they were last time, so the library shows at once and changes in place if they aren't now
const lastMeta = () => { try { return JSON.parse(localStorage.getItem("meta")); } catch { return null; } };
let changes = 0; // how often you changed something since the page opened
const keepMeta = (meta) => { if (!meta) changes++; try { if (meta) localStorage.setItem("meta", JSON.stringify(meta)); else localStorage.removeItem("meta"); } catch { /* it waits for them then */ } };

async function act(body) {
  keepMeta(null); // they're about to change
  const r = await postJSON("/api/act", body);
  absorb(r.changed);
  return r;
}

// The whole library. `early` gets the newest as soon as they're here
async function library(early) {
  const reader = (await answer("/api/items", { cache: "no-cache" })).body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "", told = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return JSON.parse(text).items || [];
    text += value;
    if (!told && text.length > FIRST) { told = true; early(arrived(text)); }
  }
}

async function load() {
  renderWaiting();
  let shown = false, whole = false;
  const show = (items, meta) => {
    // What's up already stays where it is, unless it belongs under another day or looks different now
    const as = () => JSON.stringify([state.overrides, [...state.tiles.keys()].map((id) => state.byId.has(id) && state.dayOf?.(state.byId.get(id)))]);
    const was = shown && as();
    state.partial = !whole;
    state.status = meta.status || {};
    setItems(items);
    absorbMeta(meta);
    renderStatus();
    renderNotice();
    readURL();
    listUp();
    findDays();
    state.more = true;
    if (shown && as() === was) refresh(); else apply();
    if (!$("#detail").open) openFromHash();
    shown = true;
  };
  const last = lastMeta(), now = getJSON("/api/meta");
  try {
    const items = library(async (newest) => {
      const meta = last || await now.catch(() => null);
      if (meta && !whole && !Object.keys(LOOK).some((k) => new URLSearchParams(location.search).has(k))) show(newest, meta); // a filter or a search needs all of it
    }).then((all) => { whole = true; if (last && !changes) show(all, last); return all; });
    const [all, meta] = await Promise.all([items, now]);
    const newest = changes ? await getJSON("/api/meta") : meta; // you changed something while it loaded
    show(all, newest);
    keepMeta(newest);
    // Theirs keeps working when Cloudflare stops accepting the token, but nothing new comes in
    if (!state.me.owner) getJSON("/api/cloud").then((p) => p.cloudflare.state === "problem" && toast("Nothing new is coming in. Look at Your accounts, in the menu", { bad: true })).catch(() => {});
  } catch (e) {
    state.partial = false;
    $("#home").hidden = $("#library").hidden = true;
    $("#empty").hidden = false;
    $("#empty").innerHTML = `<h2>Your library didn't load</h2><p>${esc(e.message)}</p><button class="btn primary" type="button" data-reload>Try again</button>`;
  }
}

async function refreshMeta() {
  if (state.partial) return;
  try {
    const meta = await getJSON("/api/meta");
    keepMeta(meta);
    const wasRunning = !!state.status?.running;
    state.status = meta.status || {};
    renderStatus();
    const busy = $("#detail").open || $("#panel").open || menu.button;
    // While a sync runs (or just after one), pull in new posts unless a post is open
    if ((state.status.running || wasRunning) && !busy && !state.q && window.scrollY < 400) {
      const index = await getJSON("/api/items", { cache: "no-cache" });
      if ((index.items || []).length !== state.items.length) {
        setItems(index.items);
        apply();
      }
    }
    if (!busy && state.today !== dayStart() && window.scrollY < 400) apply(); // left open overnight: Today is another day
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
  if (s.queue) parts.push(`${s.queue} waiting to be fetched`);
  else if (s.inbox) parts.push("new links waiting");
  if (s.docs) parts.push(`${s.docs.toLocaleString()} ${s.docs === 1 ? "document" : "documents"} waiting to be read`);
  const needAI = state.items.filter((it) => it.needs_ai).length;
  const job = s.ai_job;
  const jobLive = job && ["starting", "loading models", "sorting"].includes(job.state) && Date.now() / 1000 - job.updated_at < 1200;
  if (jobLive) {
    const done = (job.sorted || 0) + (job.kept_existing || 0);
    parts.push(job.state === "sorting"
      ? `Sorting new saves: ${done.toLocaleString()} of ${job.total.toLocaleString()}`
      : `About to sort ${job.total.toLocaleString()} new saves`);
  }
  if (needAI && !jobLive) parts.push(`${needAI.toLocaleString()} still to be ${state.modal ? "watched" : "sorted"}`);
  const sj = s.search_job;
  if (sj && ["starting", "loading model", "transcribing"].includes(sj.state) && Date.now() / 1000 - sj.updated_at < 1200) {
    parts.push(`Listening to videos for search: ${(sj.done || 0).toLocaleString()} of ${(sj.total || 0).toLocaleString()}`);
  }
  const si = s.search;
  if (si && si.total && (si.posts < si.total * 0.98 || si.with_vectors < si.library * 0.95)) {
    parts.push(`Search index: ${Math.min(si.with_vectors, si.library).toLocaleString()} of ${si.library.toLocaleString()} library posts`);
  }
  state.statusLine = parts.join(", "); // at the end of the menu
  state.sortHere = !state.modal && !jobLive && state.items.some((it) => it.needs_ai && allMedia(it).length);
}

// ---------- grid ----------
// Columns on a phone. 0 on anything wider: rows, which the browser lays out by itself (.rows in style.css)
const columnCount = () => (innerWidth <= 720 ? 2 : 0);

// ---------- saying what happened, and asking ----------
// They sit in the open dialog, if there is one: a dialog leaves everything outside it unclickable
const topDialog = () => [...document.querySelectorAll("dialog:modal")].at(-1) || document.body; // the chat beside the library doesn't cover it
let toastTimer, lastToast = null;
function toast(text, opts = {}) {
  const el = $("#toast"), { undo, bad } = opts;
  hideToast();
  lastToast = [text, opts];
  topDialog().append(el);
  el.classList.toggle("bad", !!bad);
  el.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button" class="linkish">Undo</button>' : ""}`;
  $("button", el)?.addEventListener("click", () => { hideToast(); undo(); });
  if (el.showPopover) el.showPopover(); else el.classList.add("shown");
  toastTimer = setTimeout(hideToast, undo || bad ? 8000 : 3500);
}
function hideToast() {
  clearTimeout(toastTimer);
  lastToast = null;
  const el = $("#toast");
  el.classList.remove("shown");
  if (el.showPopover && el.matches(":popover-open")) el.hidePopover();
}
const trouble = (what, e) => toast(`${what} (${e.message})`, { bad: true });

// For what can't be undone
function sure(title, text, yes) {
  const d = $("#sure");
  $("#sure-title").textContent = title;
  $("#sure-text").textContent = text;
  $('[value="yes"]', d).textContent = yes;
  d.returnValue = "";
  d.showModal();
  return new Promise((ok) => d.addEventListener("close", () => ok(d.returnValue === "yes"), { once: true }));
}
$("#sure").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) $("#sure").close(b.value); else if (e.target === e.currentTarget) $("#sure").close("no");
});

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
  if (button.dataset.name) button.setAttribute("aria-label", `${button.dataset.name}: ${label}`);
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
      : `<button type="button" class="menu-item${it.danger ? " danger" : ""}" role="${it.on === undefined ? "menuitem" : "menuitemradio"}"${it.on === undefined ? "" : ` aria-checked="${!!it.on}"`} data-i="${i}"><span class="l">${esc(it.label)}</span>${it.n != null ? `<span class="n">${Number(it.n).toLocaleString()}</span>` : ""}${it.on ? TICK : ""}</button>`).join("");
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
  if (!b || innerWidth <= 720) { el.style.left = el.style.top = ""; return; }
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
const VIEW_NAMES = { library: "Library", hidden: "Hidden", bin: "Bin", "bin:media": "Photos and videos in the bin" };
const listOf = (v) => (v.startsWith("list:") ? state.lists[v.slice(5)] : null);
const viewName = (v) => VIEW_NAMES[v] || (v.startsWith("group:") ? v.slice(6) : listOf(v)?.name || v);
const inWords = (p) => (p === "library" ? "the library" : p === "hidden" ? "Hidden" : p === "bin" ? "the bin" : viewName(p));

function countPlaces() {
  const places = new Map();
  for (const it of state.items) {
    const p = placeOf(it);
    if (p) places.set(p, (places.get(p) || 0) + 1);
    if (mediaBinned(it)) places.set("bin:media", (places.get("bin:media") || 0) + 1);
  }
  return places;
}

function categoryCounts() {
  const map = new Map();
  let none = 0;
  for (const it of state.items) {
    if (!inView(it)) continue;
    const c = categoryOf(it);
    if (c) map.set(c, (map.get(c) || 0) + 1); else none++;
  }
  return { map, none };
}

function tagCounts(view = state.view) {
  const map = new Map();
  for (const it of state.items) {
    if (!inView(it, view)) continue;
    for (const t of tagsOf(it)) { const k = String(t).toLowerCase(); map.set(k, (map.get(k) || 0) + 1); }
  }
  return map;
}

// How many things in the library have each tag, counted again only after a change
const libraryTags = () => (state.libTags ??= tagCounts("library"));

// The chips and menus above the library, for what's in view
function renderMenus() {
  const places = state.places = countPlaces();
  if (!["library", ARCHIVE].includes(state.view) && !places.has(state.view) && !listOf(state.view)) state.view = "library";
  const inList = state.view.startsWith("list:");
  setPick($("#view"), state.view === "library" ? "Folders" : viewName(state.view), state.view !== "library");
  setPick($("#src"), state.src === "all" ? "Source" : SOURCES[state.src], state.src !== "all");
  setPick($("#type"), state.type === "all" ? "Type" : KINDS[state.type], state.type !== "all");
  $("#src").hidden = $("#type").hidden = inList;

  const cats = inList ? { map: new Map(), none: 0 } : categoryCounts();
  if (state.cat !== "all" && !(state.cat === "none" ? cats.none : cats.map.has(state.cat))) state.cat = "all";
  // The three you save most are a press away. The rest are in Topics
  const most = [...cats.map].filter(([c]) => !/^other/i.test(c)).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c]) => c), chipped = most.includes(state.cat);
  setPick($("#cat"), state.cat === "all" || chipped ? "Topics" : state.cat === "none" ? "Not sorted yet" : state.cat, state.cat !== "all" && !chipped);
  $("#cat").hidden = cats.map.size < 4;

  const tags = inList ? new Map() : tagCounts();
  if (state.tag !== "all" && !tags.has(state.tag)) state.tag = "all";
  setPick($("#tag"), state.tag === "all" ? "Tags" : state.tag, state.tag !== "all");
  $("#tag").hidden = tags.size === 0;

  const chip = (k, v, label, on) => `<button class="pill" type="button" data-chip="${k}" data-v="${esc(on ? LOOK[k] : v)}" aria-pressed="${on}">${esc(label)}${on ? icon(ICONS.x) : ""}</button>`;
  const was = document.activeElement?.dataset?.chip && document.activeElement.textContent;
  $("#topics").innerHTML = inList ? "" : chip("unread", "1", "Unread", !!state.unread) + most.map((c) => chip("cat", c, c, state.cat === c)).join("");
  if (was) [...$("#topics").children].find((b) => b.textContent === was)?.focus({ preventScroll: true });
  // The rest is behind one button: source, type and tag, and on a phone all of them
  const on = behind().filter((k) => state[k] !== LOOK[k] && !(k === "cat" && chipped));
  setPick($("#filter"), on.length === 1 ? $(`#${on[0]} span`).textContent : on.length ? `${on.length} filters` : "Filter", on.length > 0);
  document.querySelectorAll("#sizes button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.size === document.documentElement.dataset.size)));
}

const SOURCES = { all: "All sources", x: "X", ig: "Instagram", wb: "Web pages", docs: "Documents" };
const KINDS = { all: "All types", video: "Videos", image: "Photos", text: "Text", content: "Turned into text" };
const openChoices = (key, all) => (b) => openMenu(b, Object.entries(all).map(([value, label]) => ({ label, value, on: state[key] === value })), (v) => look({ [key]: v }));
const openTypeMenu = openChoices("type", KINDS), openSrcMenu = openChoices("src", SOURCES);
const behind = () => (innerWidth <= 720 ? ["cat", "src", "type", "tag", "view"] : ["src", "type", "tag"]).filter((k) => !$(`#${k}`).hidden);
function openFilterMenu(b) {
  const open = { cat: openCatMenu, src: openSrcMenu, type: openTypeMenu, tag: openTagMenu, view: openViewMenu };
  const items = behind().map((k) => ({ label: $(`#${k}`).getAttribute("aria-label"), value: k }));
  if (filtered()) items.push({ sep: true }, { label: "Clear all", value: "clear" });
  openMenu(b, items, (k) => (k === "clear" ? clearLook() : open[k](b)));
}

// ---------- what you're looking at, in the address: a reload keeps it, and Back goes back ----------
const LOOK = { q: "", src: "all", type: "all", view: "library", cat: "all", tag: "all", unread: "", only: "" };
const lookOf = (k) => (k === "q" ? state.qRaw || "" : state[k]);
const filtered = () => Object.keys(LOOK).some((k) => k !== "view" && lookOf(k) !== LOOK[k]);

// Home is the plain address. The library says at=library, or what it's narrowed down to
function writeURL(push = false) {
  const p = new URLSearchParams();
  if (state.at === "library") for (const [k, none] of Object.entries(LOOK)) if (lookOf(k) !== none) p.set(k, lookOf(k));
  if (state.at === "library" && !p.size) p.set("at", "library");
  const search = p.size ? `?${p}` : "";
  if (search !== location.search) history[push ? "pushState" : "replaceState"](push ? null : history.state, "", location.pathname + search + location.hash);
}
const placeInURL = (p = new URLSearchParams(location.search)) => (p.get("at") === "library" || Object.keys(LOOK).some((k) => p.has(k)) ? "library" : "home");

function readURL() {
  const p = new URLSearchParams(location.search), at = placeInURL(p);
  let changed = at !== state.at;
  state.at = at;
  for (const [k, none] of Object.entries(LOOK)) {
    let v = p.get(k) ?? none;
    if (k === "type" && !KINDS[v] || k === "src" && !SOURCES[v]) v = none;
    if (v === lookOf(k)) continue;
    changed = true;
    if (k === "q") { $("#q").value = v; setQuery(v, true); } else state[k] = v;
    if (k === "only") findOnly();
  }
  state.at = at; // emptying the search box means the library, but this is Back
  return changed;
}

const noQuery = () => { $("#q").value = ""; if (state.qRaw || state.q) setQuery("", true); };
// Look at something else in the library: a source, a topic, a folder…
function look(change = {}) {
  state.read = new Set(state.opened);
  go("library", { only: "", ...change });
}
function clearLook() {
  noQuery();
  look({ ...LOOK, view: state.view });
}
// Home, or the library: all of it, unless you say what
function go(at, change = LOOK) {
  putAway();
  if (at === "home") noQuery();
  const { q, ...rest } = change;
  Object.assign(state, rest, { at });
  apply();
  writeURL(true);
  window.scrollTo(0, 0);
}
// Just the saves the chat counted
function showOnly(how) {
  noQuery();
  look({ ...LOOK, only: how });
  findOnly();
}
async function findOnly() {
  const how = state.only;
  state.onlyIds = null;
  if (!how) return;
  try {
    const { ids } = await getJSON(`/api/find?${how}`);
    if (state.only !== how) return;
    state.onlyIds = new Set(ids);
  } catch (e) { return trouble("Couldn't find them", e); }
  if (state.items.length) apply();
}

function openViewMenu(b) {
  const places = countPlaces();
  const n = (p) => places.get(p) || 0;
  const one = (p) => ({ label: viewName(p), value: p, n: n(p), on: state.view === p });
  const items = [one("library"), one(ARCHIVE)];
  for (const p of ["hidden", "bin", "bin:media"]) if (n(p)) items.push(one(p));
  const groups = groupNames();
  if (groups.length) items.push({ head: "Folders" }, ...groups.map((g) => one(`group:${g}`)));
  const lists = Object.entries(state.lists).sort((x, y) => x[1].name.localeCompare(y[1].name));
  if (lists.length) items.push({ head: "Lists" }, ...lists.map(([id, l]) => ({ label: l.name, value: `list:${id}`, n: l.entries.length, on: state.view === `list:${id}` })));
  openMenu(b, items, (v) => look({ view: v, cat: "all", tag: "all" }));
}

function openCatMenu(b) {
  const { map, none } = categoryCounts();
  const all = [...map.values()].reduce((a, k) => a + k, none);
  const items = [{ label: "All topics", value: "all", n: all, on: state.cat === "all" }, { sep: true },
    ...[...map].sort((x, y) => y[1] - x[1]).map(([c, k]) => ({ label: c, value: c, n: k, on: state.cat === c }))];
  if (none) items.push({ label: "Not sorted yet", value: "none", n: none, on: state.cat === "none" });
  openMenu(b, items, (v) => look({ cat: v }));
}

function openTagMenu(b) {
  const counts = [...tagCounts()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, 400);
  const mine = new Set(Object.values(state.tags).flatMap((t) => t.add || []));
  const item = ([t, k]) => ({ label: t, value: t, n: k, on: state.tag === t });
  const yours = counts.filter(([t]) => mine.has(t)), ai = counts.filter(([t]) => !mine.has(t));
  const items = [{ label: "All tags", value: "all", on: state.tag === "all" }];
  if (yours.length) items.push({ head: "Your tags" }, ...yours.map(item));
  if (ai.length) items.push({ head: yours.length ? "Added for you" : "Tags" }, ...ai.map(item));
  openMenu(b, items, (v) => look({ tag: v }), { find: counts.length > 12 ? "Find a tag" : null });
}

// Where a post can go: the library, Archive, Hidden, a folder, a new one, the bin
function placeItems(here, current = false) {
  const mark = (v) => (current ? { on: v === here } : {});
  const items = [];
  for (const v of ["library", ARCHIVE, "hidden"]) if (current || v !== here) items.push({ label: viewName(v), value: v, ...mark(v) });
  const groups = groupNames().filter((g) => current || `group:${g}` !== here);
  if (groups.length) items.push({ head: "Folders" }, ...groups.map((g) => ({ label: g, value: `group:${g}`, ...mark(`group:${g}`) })));
  items.push({ label: "New folder…", ask: "Name the new folder", value: (name) => `group:${name}` });
  if (here !== "bin") items.push({ sep: true }, { label: "Bin", value: "bin", danger: true });
  return items;
}

function renderBulk() {
  const bar = $("#bulk");
  const n = state.list.length, v = state.view;
  const inList = v.startsWith("list:"), inBin = v === "bin" || v === "bin:media", them = n === 1 ? "it" : `these ${n.toLocaleString()}`;
  bar.hidden = ["library", ARCHIVE].includes(v) || (!n && !inList);
  if (bar.hidden) return;
  $("#bulk-move").hidden = inList || inBin;
  setPick($("#bulk-move"), `Move these ${n.toLocaleString()} to`);
  $("#bulk-restore").hidden = !inBin || !n;
  $("#bulk-restore").textContent = v === "bin" ? `Restore ${them}` : `Show ${them} as media again`;
  $("#bulk-delete").hidden = inList || !n;
  $("#bulk-delete").textContent = v === "bin:media" ? `Delete the photos and videos of ${them} forever` : v === "bin" && n === (state.places.get("bin") || 0)
    ? "Empty bin" : `Delete these ${n.toLocaleString()} forever`;
  $("#bulk-drop-list").hidden = !inList;
}

// Empty prints while the library loads
function renderWaiting() {
  state.at = placeInURL();
  showPlace(true);
  resetGrid();
  $("#empty").hidden = true;
  $("#grid").setAttribute("aria-busy", "true");
  $("#grid").innerHTML = boneGrid(columnCount(), 3);
  $("#strips").innerHTML = `<div class="sect"></div>${boneGrid(columnCount(), 1)}`;
}

function resetGrid() {
  state.tiles = new Map();
  const grid = $("#grid");
  document.body.append($("#detail")); // it can be open in place, among the tiles
  grid.innerHTML = "";
  grid.removeAttribute("aria-busy");
  state.sections = new Map();
}

// ---------- the latest, by day ----------
// Days don't matter in a search or a list
function findDays() {
  state.today = dayStart();
  state.dayOf = state.view === "library" && !state.q ? byDay(state.list, state.items) : null;
}

function sectionFor(k) {
  if (state.sections.has(k)) return state.sections.get(k);
  const el = document.createElement("section"), grid = document.createElement("div");
  grid.className = "grid";
  const cols = Array.from({ length: columnCount() }, () => Object.assign(document.createElement("div"), { className: "col" }));
  grid.append(...cols);
  if (!cols.length) { grid.classList.add("rows"); cols.push(grid); }
  if (k !== PLAIN) {
    el.className = "day";
    el.innerHTML = `<h2>${esc(dayName(k))}</h2>`;
  }
  el.append(grid);
  const later = [...state.sections].filter(([x]) => x > k).sort((a, b) => a[0] - b[0])[0]?.[1].el;
  $("#grid").insertBefore(el, later || null);
  state.sections.set(k, { el, cols });
  return state.sections.get(k);
}

// A day whose posts are all gone loses its heading
function emptyDays() {
  if (!state.dayOf) return;
  const days = new Set(state.list.map(state.dayOf));
  for (const [k, { el }] of state.sections) el.hidden = !days.has(k);
}

// Lay the grid out afresh, for a different search or filter
function apply() {
  listUp();
  renderComing();
  findDays();
  resetGrid();
  showPlace();
  if (state.at === "library") renderMore();
  if ($("#detail").open) showDetail();
}

// Home or the library, and which tab that is
function showPlace(waiting = false) {
  for (const at of ["home", "library"]) $(`#${at}`).hidden = state.at !== at || (!state.items.length && !waiting);
  for (const a of document.querySelectorAll(".tabs a")) if (a.dataset.at === state.at) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  $("#page-name").textContent = state.at === "home" ? "Home" : viewName(state.view);
  $("#glow").classList.toggle("on", state.at === "home" && !!$("#glow").innerHTML);
}

// Something in it changed: take out what no longer belongs and redo the rest in place, so you stay where you were
function refresh(changed = []) {
  if (state.today !== dayStart()) return apply(); // it's a new day
  listUp();
  renderComing();
  const now = new Map(state.list.map((x) => [x.id, x]));
  for (const [id, tile] of state.tiles) {
    tile.hidden = !now.has(id);
    if (now.has(id) && changed.includes(id)) {
      const fresh = tileFor(now.get(id));
      tile.replaceWith(fresh);
      state.tiles.set(id, fresh);
    }
  }
  if (state.at === "library" && state.list.some((x) => !state.tiles.has(x.id)) && $("#more").getBoundingClientRect().top < innerHeight + 1200) renderMore();
  emptyDays();
  placeDetail();
}

// Under what's there: more is on its way
function renderComing() {
  const coming = state.partial || (!state.list.length && (state.searching || (state.only && !state.onlyIds)));
  $("#more").innerHTML = coming ? boneGrid(columnCount(), 2) : "";
}

// What belongs in the grid now, and the line above it
function listUp() {
  state.libTags = null;
  state.build = state.view === "bin:media" ? (it) => buildTile(it, "media") : buildTile;
  state.hashOf = (it) => `#p/${encodeURIComponent(it.id)}`;
  if (state.view.startsWith("list:") && listOf(state.view)) return listEntries();
  renderMenus();
  state.list = state.items.filter(matches);
  if (state.q && state.found) {
    state.list = state.list.map((it, i) => [it, i]).sort((a, b) => rankOf(a[0]) - rankOf(b[0]) || a[1] - b[1]).map(([it]) => it);
  }
  const n = state.list.length, some = `${n.toLocaleString()} ${n === 1 ? "save" : "saves"}`;
  const count = $("#count");
  const link = (label, data) => { const b = document.createElement("button"); b.type = "button"; b.className = "linkish"; Object.assign(b.dataset, data); b.textContent = label; return b; };
  $("#ask").hidden = !(chat.ready() && state.qRaw);
  $("#ask b").textContent = state.qRaw || "";
  $("#ask kbd").hidden = !isQuestion(state.qRaw || "");
  count.textContent = "";
  if (state.only) {
    count.textContent = state.onlyIds ? `${some} ${describe(state.only)}` : "Finding them…";
  } else if (state.q) {
    count.textContent = state.searching ? "Searching…" : n ? `${n.toLocaleString()} ${n === 1 ? "result" : "results"}` : "";
    const elsewhere = new Map();
    for (const it of state.items) {
      const p = placeOf(it);
      if (p && !inView(it) && searchHit(it)) elsewhere.set(p, (elsewhere.get(p) || 0) + 1);
    }
    for (const [p, k] of elsewhere) count.append(count.textContent ? ", " : "", link(`${k.toLocaleString()} in ${inWords(p)}`, { gotoView: p }));
    if (state.searchTrouble) count.append(". Only exact words were searched, the rest didn't answer");
  } else if (state.view === "bin") count.textContent = n ? "Deleted saves stay here until you empty the bin" : "";
  else if (state.view === "bin:media") count.textContent = n ? "These saves are kept as text. Their photos and videos stay here until you delete them" : "";
  else if (state.view === "hidden") count.textContent = n ? "Left out of your library, mostly posts that were only for fun" : "";
  else if (filtered() && !state.unread && n && !state.partial) count.textContent = some;
  if (filtered() && (state.only || [...$("#topics").querySelectorAll('[aria-pressed="true"]')].length !== 1)) {
    const tools = document.createElement("span");
    tools.className = "count-tools";
    tools.append(link("Clear", { clear: "" }));
    count.append(tools);
  }
  renderEmpty(state.places.get(state.view) || 0, n);
  renderBulk();
  renderPicked();
  renderHome();
}

// A list: its entries, newest first
function listEntries() {
  const listId = state.view.slice(5);
  const list = state.lists[listId];
  state.build = buildEntryTile;
  state.hashOf = (e) => `#e/${encodeURIComponent(listId)}/${encodeURIComponent(e.id)}`;
  const all = [...list.entries].reverse();
  $("#ask").hidden = true;
  state.list = state.q ? all.filter((e) => [e.title, e.place, e.note].join(" ").toLowerCase().includes(state.q)) : all;
  renderMenus();
  const n = state.list.length;
  $("#count").textContent = n ? `${n.toLocaleString()} in ${list.name}` : "";
  const el = $("#empty");
  el.hidden = n > 0 || state.at === "home";
  if (!n) el.innerHTML = all.length ? "<h2>No results</h2><p>Try fewer words</p>"
    : "<h2>Nothing in this list yet</h2><p>Open something you saved and press Add to list</p>";
  renderBulk();
  renderPicked();
}

function renderEmpty(total, n) {
  const el = $("#empty"), none = !state.items.length && !state.partial;
  el.hidden = n > 0 || state.partial || state.searching || (state.only && !state.onlyIds) || (state.at === "home" && !none);
  if (el.hidden) return;
  const clear = `<button class="btn primary" type="button" data-clear>Show all</button>`;
  el.innerHTML = none ? `<h2>Nothing saved yet</h2>
     <p>Add photos, notes, files, links to posts and pages, or your Instagram export. They show up here in a few minutes, sorted for you</p>
     <button class="btn primary" type="button" data-open-add>Add something</button>`
    : state.q ? `<h2>No results</h2><p>Try fewer words, or say it another way</p>${clear}`
    : state.unread && filtered() ? `<h2>You're all caught up</h2><p>You've opened everything here</p>${clear}`
    : state.view === ARCHIVE && !total ? "<h2>Nothing archived yet</h2><p>Archive what you're done with. It leaves Home and the library, and search still finds it</p>"
    : `<h2>Nothing here</h2><p>${total ? "No saves fit all of these filters" : "What you put here shows up here"}</p>${total ? clear : ""}`;
}

function tileFor(x) {
  const tile = state.build(x);
  tile.dataset.id = x.id;
  if (state.picked) markPicked(tile);
  return tile;
}

// ---------- Home ----------
function renderHome() {
  if (state.at !== "home" || !state.items.length) return;
  doing.home();
  const here = state.items.filter((it) => placeOf(it) === "library" && displayOf(it) !== "gone"), fresh = here.slice(0, 4);
  // Four you never opened, different ones each day
  const today = Math.floor(dayStart() / 86400), order = (id) => [...id].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, today);
  const old = !doing.known() || state.partial ? [] : here.slice(4).filter((it) => !state.opened.has(it.id)).map((it) => [order(it.id), it]).sort((a, b) => a[0] - b[0]).slice(0, 4).map(([, it]) => it);
  const rows = [["Recently saved", fresh, ""], ["You haven't opened these yet", old, "1"]].filter(([, its]) => its.length);
  const el = $("#strips"), now = JSON.stringify(rows.map(([name, its]) => [name, its.map((it) => [it.id, displayOf(it), titleOf(it)])]));
  if (el.dataset.was === now) return; // drawn again only when it changed
  el.dataset.was = now;
  el.replaceChildren(...rows.map(([name, its, see]) => {
    const row = document.createElement("section");
    row.innerHTML = `<div class="sect"><h2>${name}</h2><button class="linkish" type="button" data-see="${see}">See all</button></div><div class="fresh"></div>`;
    row.lastChild.append(...its.map((it) => buildTile(it)));
    return row;
  }));
}

const nearEnd = new IntersectionObserver((entries) => {
  if (entries.some((en) => en.isIntersecting) && state.more) renderMore();
}, { rootMargin: "1200px" });
function renderMore() {
  let room = PAGE;
  state.more = false;
  for (const x of state.list) {
    if (state.tiles.has(x.id)) continue;
    if (!room--) { state.more = true; break; }
    const tile = tileFor(x);
    sectionFor(state.dayOf ? state.dayOf(x) : PLAIN).cols.reduce((a, b) => (b.offsetHeight < a.offsetHeight ? b : a)).append(tile);
    state.tiles.set(x.id, tile);
  }
  emptyDays();
  placeDetail(); // the last row can have changed under an open one
  nearEnd.unobserve($("#more")); // it only speaks up on a change, and after short posts the end can still be near: ask again
  nearEnd.observe($("#more"));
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

// What a save is, when it has no picture to show
const kindOf = (it) => (["nt", "nb"].includes(it.platform) ? "note" : it.platform === "wb" ? "page" : isDoc(it) ? "document" : "post");
// Its picture, as an address, or nothing
function pictureOf(it) {
  const m = mediaGone(it) ? null : allMedia(it)[0], key = it.doc?.cover || (displayOf(it) === "media" && m ? m.thumb || m.poster || (m.type === "image" ? m.key : "") : "");
  return key ? media(key) : "";
}
const fromLine = (it) => `<span class="from">${placeOf(it) === ARCHIVE && state.view !== ARCHIVE ? "Archived, " : ""}${esc(isDoc(it) && it.platform !== "wb" ? PLATFORM[it.platform] : whoOf(it))}</span>`;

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

function buildTile(it, d = displayOf(it)) {
  const a = document.createElement("a");
  a.className = "tile";
  a.href = `#p/${encodeURIComponent(it.id)}`;
  const why = whyOf(it);
  if (why?.length) {
    const w = hitWhy(why);
    if (w.m != null && !String(w.m).startsWith("q")) a.dataset.seekM = w.m;
    if (w.t != null) a.dataset.seekT = w.t;
  }
  const shape = (r) => a.style.setProperty("--ar", r);
  shape(1.25);

  if (d === "gone") {
    a.href = it.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.innerHTML = `<div class="gone"><strong>Couldn't save this post</strong><br>${esc(it.error || "")}<br>Open it on ${PLATFORM[it.platform]} instead</div>`;
    return a;
  }

  if (d === "media" || it.doc?.cover) {
    const m = allMedia(it)[0], found = d === "media" && hitPicture(it, why);
    const thumb = found?.src || (it.doc?.cover ? media(it.doc.cover) : media(m.thumb || m.poster || (m.type === "image" ? m.key : "")));
    shape(it.doc?.cover ? 1.9 : m.width && m.height ? Math.min(Math.max(m.width / m.height, .7), 1.9).toFixed(3) : 1);
    a.innerHTML = `<span class="pic">${thumb ? `<img src="${thumb}" alt="${esc(m?.alt || titleOf(it))}" loading="lazy" decoding="async">` : ""}${found ? `<span class="badge">${found.label}</span>` : badge(it)}</span>
      <p class="title">${esc(titleOf(it))}</p>${hitHTML(it, why)}${fromLine(it)}`;
    return a;
  }

  // No picture: what it says, on a card of its kind's colour
  const say = (s) => String(s || "").replace(/\[\\\[[^\]]{1,12}\\\]\]\([^)]*\)/g, "").replace(/!?\[([^\]]*)\]\([^)\s]*\)?/g, "$1").replace(/[#*_`>|]+/g, " ").replace(/\s+/g, " ").trim();
  const title = titleOf(it), words = say(d === "text" && !isDoc(it) ? it.text || it.article?.title || it.ai?.summary : it.ai?.summary || it.doc?.about || it.doc?.problem && `Only the link is kept: ${it.doc.problem}` || it.text || it.ai?.content) || title;
  shape(words.length > 110 ? 1.1 : words.length > 50 ? 1.3 : 1.5);
  const told = words.startsWith(say(title).replace(/…$/, "")); // the card says it already
  a.innerHTML = `<span class="word k-${kindOf(it)}"><span>${esc(words.slice(0, 260))}</span></span>${told ? "" : `<p class="title">${esc(title)}</p>`}${hitHTML(it, why)}${fromLine(it)}`;
  return a;
}

// An entry in one of your lists: its kept photos, its name and place
const entryPhotos = (e) => (e.photos || []).map((p) => ({ type: p.video ? "video" : "image", key: p.key }));

function buildEntryTile(e) {
  const a = document.createElement("a");
  a.className = "tile";
  a.href = state.hashOf(e);
  const photos = entryPhotos(e);
  const pic = photos.find((m) => m.type === "image");
  const place = `<span class="from">${esc(e.place && e.place !== e.title ? e.place : "")}</span>`;
  a.style.setProperty("--ar", pic ? 1 : 1.25);
  a.innerHTML = (pic
    ? `<span class="pic"><img src="${media(pic.key)}" alt="${esc(e.title)}" loading="lazy" decoding="async">${photos.length > 1 ? `<span class="badge">${photos.length} photos</span>` : ""}</span>`
    : `<span class="word k-post"><span>${esc(e.note || e.title)}</span></span>`) + `<p class="title">${esc(e.title)}</p>${place}`;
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
  const list = mediaGone(it) ? [] : allMedia(it);
  let i = seek?.m != null && list[Number(seek.m)] ? Number(seek.m) : 0;
  const first = i;
  const draw = () => {
    stage.innerHTML = `<div class="slide">${slideHTML(list[i], autoplay && i === first)}</div>` +
      (list.length > 1 ? `<div class="slider-ctl"><button type="button" class="icon-btn" data-s="-1" aria-label="Previous photo or video">${icon("M11 4L6 9l5 5")}</button><span>${i + 1} of ${list.length}</span><button type="button" class="icon-btn" data-s="1" aria-label="Next photo or video">${icon("M7 4l5 5-5 5")}</button></div>` : "");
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

function renderReader(it, stay = false) {
  const reader = $("#reader"), y = scrollerOf()?.scrollTop, open = $("#tell")?.open;
  reader.innerHTML = `<div class="says" tabindex="-1">${isDoc(it) ? docHTML(it) : postHTML(it)}${tagsHTML(it)}</div><aside class="with">${withHTML(it)}</aside>`;
  if (stay && open) $("#tell").open = true;
  if (isDoc(it) && !isSite(it)) showDocText(it);
  scrollerOf().scrollTop = stay ? y : 0;
  showConnections(it);
}
// What scrolls: the whole page, or its text when it's open among the tiles
const inPlace = () => $("#detail").open && !$("#detail").matches(":modal");
const scrollerOf = () => (inPlace() ? $(".says") : $(".detail-inner"));

function postHTML(it) {
  const d = displayOf(it);
  const ai = it.ai || {};
  const hasMedia = allMedia(it).length > 0;
  const turned = d === "content";
  let html = whoLine(it, whoOf(it), [it.author?.name, `${PLATFORM[it.platform]}${it.created_at ? `, ${day(it.created_at)}` : ""}`]);

  if (ai.title || it.article?.title) html += `<h2>${esc(ai.title || it.article.title)}</h2>`;

  if (!turned && ai.summary) html += `<p class="gist">${esc(ai.summary)}</p>`;

  if (turned) {
    const what = mediaNoun(it), show = `<button class="linkish" type="button" data-reveal>${$("#stage").classList.contains("open") ? "Hide" : "Show"} the ${what}</button>`;
    html += `<p class="reveal">${mediaGone(it) ? `The ${what} ${what === "images" ? "were" : "was"} deleted, the text is kept`
      : mediaBinned(it) ? `The ${what} ${what === "images" ? "are" : "is"} in the bin ${show} <button class="linkish" type="button" data-unbin>Take ${what === "images" ? "them" : "it"} out</button>` : show}</p>`;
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

  if (!turned && hasMedia && ai.content) html += section("Notes", `<div class="md">${md(ai.content)}</div>`, true);
  if (ai.transcript) html += section("What's said", `<div class="pre">${plain(ai.transcript)}</div>`);
  if (ai.on_screen_text) html += section("Text on screen", `<div class="pre">${plain(ai.on_screen_text)}</div>`);
  if (ai.links?.length) html += section("Mentioned", `<ul class="links">${ai.links.map((l) => `<li>${plain(l)}</li>`).join("")}</ul>`, true);
  return html;
}

const whoLine = (it, who, facts) => `<div class="who-line"><strong>${esc(who)}</strong>${facts.filter(Boolean).map((f) => `<span>${esc(f)}</span>`).join("")}${originalHTML(it)}</div>`;
// Beside what it says: what it goes with, thinking about it, and telling docsource what to do with it
const withHTML = (it) => `<section id="goes" hidden></section>
  ${chat.ready() ? `<button class="btn think-this" type="button" data-think>${icon(ICONS.think)}Think about this</button>` : ""}
  ${it.status === "ok" ? `<details class="tell" id="tell"><summary>Do something with it</summary><div id="ask-box">${askHTML(it)}</div></details>` : ""}${factsHTML(it)}`;

// Where it lives and how it's shown. What you can change is in the More menu
function factsHTML(it) {
  const ai = it.ai || {}, place = placeOf(it), out = [];
  if (ai.category) out.push(`${ai.category}${ai.place ? `, ${ai.place}` : ""}`);
  if (it.saved_at) out.push(`${isDoc(it) && it.platform !== "wb" ? "Last changed" : "Saved"} ${day(it.saved_at)}`);
  if (place === "bin") out.push(`In the bin since ${day(state.bin[it.id].at / 1000)}, moved by ${byWhom(state.bin[it.id].by)}`);
  else if (place === "hidden") out.push(state.notSaved.has(it.id) ? "Hidden: it isn't in your Instagram saves, maybe you only liked it" : `Hidden${state.keep[it.id] === false ? "" : ", because it looked like it was only for fun"}`);
  else if (place !== "library") out.push(`In ${viewName(place)}`);
  if (allMedia(it).length) {
    if (it.needs_ai) out.push(state.modal && it.ai ? "The caption doesn't say it all, so the rest is looked at in a few hours" : "Not looked at yet");
    else if (state.overrides[it.id]) out.push(`Shown as ${displayOf(it) === "content" ? "text" : "media"}: your choice`);
    else if (ai.reason) out.push(`Shown as ${displayOf(it) === "content" ? "text" : "media"}: ${ai.reason}`);
  }
  return `<ul class="facts">${out.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
}

// ---------- what you can do with the open one: always in reach, whatever its length ----------
const icon = (d) => `<svg viewBox="0 0 18 18" class="line" aria-hidden="true"><path d="${d}"/></svg>`;
const ICONS = {
  list: "M3 4.5h9M3 9h6M3 13.5h5M13 9v6M10 12h6", tag: "M3 3h5.6L15 9.4 9.4 15 3 8.6zM6 6h.01",
  think: "M3 4h12v8H8.6L5.5 14.6V12H3z", archive: "M2.8 3.8h12.4V7H2.8zM4 7v7.6h10V7M7.2 9.8h3.6", x: "M4.5 4.5l9 9M13.5 4.5l-9 9", bin: "M3.5 5h11M7 5V3.4h4V5M5 5l.7 9.6h6.6L13 5",
  back: "M6.5 3.5L3.5 6.5l3 3M4 6.5h6.8a3.6 3.6 0 010 7.2H7", more: "M4 9h.01M9 9h.01M14 9h.01",
};
function actButton(act, label, key, more = "") {
  return `<button type="button" class="act" data-act="${act}"${key ? ` title="${label} (${key.length > 1 ? key : key.toUpperCase()})" aria-keyshortcuts="${key}"` : ""}${more}>${icon(ICONS[["restore", "unarchive"].includes(act) ? "back" : act])}<span>${label}</span></button>`;
}
const onLists = (id) => Object.entries(state.lists).filter(([, l]) => l.entries.some((e) => e.from === id)).map(([k]) => k);

function renderActs(it) {
  const menuish = ' aria-haspopup="menu" aria-expanded="false"';
  $("#acts").innerHTML = state.openEntry
    ? `<button type="button" class="act" data-unlist>${icon(ICONS.bin)}<span>Remove</span></button>`
    : (state.bin[it.id] ? actButton("restore", "Restore", "Delete")
      : (placeOf(it) === ARCHIVE ? actButton("unarchive", "Unarchive", "e") : actButton("archive", "Archive", "e"))
        + actButton("list", "Add to list", "l", `${menuish}${onLists(it.id).length ? " data-on" : ""}`) + actButton("tag", "Add tags", "t", menuish)
        + actButton("bin", "Delete", "Delete")) + actButton("more", "More", "", menuish);
  const near = sequence(), i = near.findIndex((x) => x.id === (state.openEntry?.id || it.id));
  $("#close span").textContent = inPlace() ? "Close" : state.at === "home" ? "Home" : "Back";
  $("#prev").disabled = i <= 0;
  $("#next").disabled = i < 0 || i >= near.length - 1;
}
// What Previous and Next go through: the cards it was opened from on Home, or the library as it's shown
function sequence() {
  const cards = state.at === "home" && !state.openEntry ? doing.cards() : [];
  return cards.some((x) => x.id === state.openId) ? cards : state.list;
}

function doAct(name, it) {
  const b = $(`#acts [data-act="${name}"]`);
  if (!b) return;
  if (name === "list") return openMenu(b, listItems([it]), (v) => toList([it], v));
  if (name === "archive") return archive([it.id]);
  if (name === "unarchive") return setPlace([it.id], "out");
  if (name === "tag") return tagMenu(b, [it]);
  if (name === "bin") return binPosts([it.id]);
  if (name === "restore") return restorePosts([it.id]).then(() => toast("Back in the library"), () => {});
  if (name === "more") return openMore(b, it);
}

function openMore(b, it) {
  const items = [], shown = displayOf(it), wb = it.platform === "wb";
  if (it.url || it.doc?.file) items.push({ label: originalLabel(it), value: "open" });
  if (allMedia(it).length && !mediaGone(it)) items.push({ label: shown === "content" ? `Show the ${mediaNoun(it)}` : "Show as text", value: shown === "content" ? "as:media" : "as:content" });
  if (chat.ready()) items.push({ label: "Think about this", value: "chat" });
  if (wb) items.push({ label: isSite(it) ? "Keep as an article" : "Keep as a link", value: isSite(it) ? "as:content" : "as:media" });
  if (state.overrides[it.id] && !mediaGone(it)) items.push({ label: "Choose for me how it's shown", value: "as:" });
  items.push({ label: "Move to…", value: "place" });
  if (typeof state.keep[it.id] === "boolean" || state.groups[it.id]) items.push({ label: "Choose for me where it goes", value: "ai" });
  items.push({ sep: true }, { label: "Delete forever", value: "delete", danger: true });
  openMenu(b, items, (v) => {
    if (v === "open") return window.open(it.doc?.file ? media(it.doc.file) : it.url, "_blank", "noopener");
    if (v === "chat") return chat.open(it);
    if (v.startsWith("as:")) return setDisplay([it.id], v.slice(3));
    if (v === "place") return openMenu(b, placeItems(placeOf(it), true), (to) => movePost(it.id, to));
    if (v === "ai") return setPlace([it.id], "ai");
    deletePosts([it.id]);
  });
}

// ---------- your lists ----------
function listItems(its) {
  const lists = Object.entries(state.lists).sort((x, y) => x[1].name.localeCompare(y[1].name));
  const on = (id) => its.every((it) => onLists(it.id).includes(id));
  return [...lists.map(([id, l]) => ({ label: l.name, value: { id, name: l.name, off: on(id) }, n: l.entries.length, on: on(id) })), ...(lists.length ? [{ sep: true }] : []),
    { label: "New list…", ask: "Name the new list", verb: "Add", value: (name) => ({ name }) }];
}
// Add to a list with its photos, straight away. One that's on it already is taken off
async function toList(its, { id, name, off }) {
  const entries = () => Object.entries(state.lists).filter(([, l]) => l.name.toLowerCase() === name.toLowerCase()).flatMap(([list, l]) => l.entries.filter((e) => its.some((it) => it.id === e.from)).map((e) => [list, e.id]));
  const takeOff = async () => { for (const [list, entry] of entries()) await act({ op: "unlist", list, entry }); afterChange(); };
  try {
    if (off) { await takeOff(); return toast(`Removed from ${name}`, { undo: () => toList(its, { name }) }); }
    toast(`Adding to ${name}…`);
    for (let i = 0; i < its.length; i += 40) await act({ op: "run", posts: its.slice(i, i + 40).map(snapshotOf), actions: [{ type: "list", list: name, photos: "pictures" }] });
    afterChange();
    toast(`${its.length > 1 ? `${its.length.toLocaleString()} added` : "Added"} to ${name}`, { undo: () => takeOff().catch((e) => trouble("Couldn't take it off", e)) });
  } catch (e) { trouble("Couldn't change the list", e); }
}

// ---------- connections: what a save goes with ----------
// Made by themselves, like the AI's tags: × takes one off for good, and you can add your own. Two things connect
// when they're close in meaning: the sync gives every pair a weight, and all the very close ones show. Sharing words or tags is never enough, but when the
// meaning is only fairly close it settles it. Measured on a library of 2,400: from .78 up pairs belong together,
// under .74 most don't
const CLOSE = .78, FAIRLY = .74, SAME_LINK = .7;
const pairOf = (a, b) => [a, b].sort().join("|");
const SOCIAL = /^(www\.)?(x|twitter|instagram|t|youtube|youtu|linkedin|facebook)\.(com|co|be)$/;
function linksOf(it) {
  if (it._links) return it._links;
  const out = new Set();
  for (const l of [...(it.ai?.links || []), it.platform === "wb" ? it.url : "", it.link?.url || ""]) {
    try {
      const u = new URL(/^https?:/.test(l) ? l : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(l) ? `https://${l}` : "");
      if (!SOCIAL.test(u.hostname)) out.add(u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/$/, ""));
    } catch { /* a handle or a name, not a link */ }
  }
  return (it._links = out);
}

function connectionsOf(it) {
  const close = new Map((state.near.get(it.id) || []).map((n) => [n.id, n.score]));
  const tags = new Set(tagsOf(it).map((t) => String(t).toLowerCase())), links = linksOf(it), place = it.ai?.place?.toLowerCase();
  const many = libraryTags(), all = Math.max(20, state.items.length);
  const out = [];
  for (const o of state.items) {
    if (o.id === it.id || displayOf(o) === "gone") continue;
    const said = state.connections[pairOf(it.id, o.id)];
    if (said?.no || (placeOf(o) !== "library" && !(said?.kept && placeOf(o) !== null && placeOf(o) !== "bin"))) continue;
    const near = close.get(o.id) || 0;
    // A tag both have says more the fewer things have it
    const shared = tags.size ? tagsOf(o).map((t) => String(t).toLowerCase()).filter((t) => tags.has(t) && (many.get(t) || 1) < Math.max(4, all * .05))
      .sort((a, b) => many.get(a) - many.get(b)).slice(0, 2) : [];
    const link = links.size ? [...linksOf(o)].find((l) => links.has(l)) : null;
    const same = place && o.ai?.place?.toLowerCase() === place ? o.ai.place : null;
    // One you followed stays, from both sides
    if (!said?.kept && !said?.n && near < (link ? SAME_LINK : shared.length || same ? FAIRLY : CLOSE)) continue;
    const score = near + shared.length * .02 + (link ? .05 : 0) + (same ? .02 : 0) + Math.min(.06, (said?.n || 0) * .02);
    const by = agentName(said?.by);
    // Only close in meaning: say what the other one is about, so you can see for yourself
    const why = said?.kept ? (by ? `Linked by ${by}` : "You linked these")
      : link ? `Both mention ${link}` : shared.length ? `Both about ${joinWords(shared)}` : same ? `Both in ${same}` : o.ai?.summary || o.doc?.about || "About the same thing";
    out.push({ it: o, kept: !!said?.kept, sure: near >= CLOSE || !!said?.n, score, why });
  }
  // Yours, then all the very close ones. With fewer than five, the best of the weaker ones fill in, leaning towards
  // different topics and people: those are the ones you wouldn't think of
  const strongest = (a, b) => b.score - a.score, kept = out.filter((x) => x.kept).sort(strongest);
  const pick = out.filter((x) => !x.kept && x.sure).sort(strongest), rest = out.filter((x) => !x.kept && !x.sure);
  const worth = (x) => x.score - pick.filter((y) => categoryOf(y.it) === categoryOf(x.it)).length * .015 - pick.filter((y) => whoOf(y.it) === whoOf(x.it)).length * .02
    - (pick.some((y) => titleOf(y.it) === titleOf(x.it)) ? 1 : 0);
  while (pick.length < 5 && rest.length) {
    const best = rest.reduce((a, b) => (worth(b) > worth(a) ? b : a));
    if (worth(best) < 0) break; // the same thing twice
    pick.push(rest.splice(rest.indexOf(best), 1)[0]);
  }
  return [...kept, ...pick];
}

async function showConnections(it) {
  if (!state.near.has(it.id)) {
    renderConnections(it); // what's known here, while the index answers
    try { state.near.set(it.id, (await getJSON(`/api/related?id=${encodeURIComponent(it.id)}`, { cache: "default" })).near); } catch { return renderConnections(it, "Couldn't look for related saves. Open this again to retry"); }
    if (state.openId !== it.id) return;
  }
  renderConnections(it);
}

function renderConnections(it, none = state.near.has(it.id) ? "Nothing like this in your library yet" : "") {
  const box = $("#goes");
  if (!box) return;
  const found = connectionsOf(it);
  const typing = box.contains(document.activeElement);
  if (typing) return; // you're looking for one to connect
  const picture = (o) => { const src = pictureOf(o); return src ? `<img src="${src}" alt="" loading="lazy">` : `<span class="no-pic k-${kindOf(o)}" aria-hidden="true">${esc((titleOf(o).match(/[\p{L}\p{N}]/u) || ["·"])[0].toUpperCase())}</span>`; };
  box.innerHTML = `<h3>Related</h3>
    ${found.length ? `<ul class="near">${found.map(({ it: o, kept, why }) => `<li${kept ? ' class="kept"' : ""}>
      <a href="#p/${encodeURIComponent(o.id)}" data-follow="${esc(o.id)}">${picture(o)}<span class="go-t"><b>${esc(titleOf(o))}</b><span>${esc(why)}</span></span></a>
      <button class="icon-btn plain small" type="button" data-unconnect="${esc(o.id)}" aria-label="Not related: ${esc(titleOf(o))}" title="Not related"><svg viewBox="0 0 18 18" class="line" aria-hidden="true"><path d="M5 5l8 8M13 5l-8 8"/></svg></button></li>`).join("")}</ul>` : none ? `<p class="why">${none}</p>` : bones(2)}
    <div class="go-add"><label class="sr" for="go-find">Link another save</label><input id="go-find" type="search" autocomplete="off" placeholder="Link another save"><ul id="go-found" class="near" hidden></ul></div>`;
  box.hidden = false;
}

async function sayConnected(it, id, how, undo = "clear") {
  const key = pairOf(it.id, id), was = state.connections[key];
  const now = { ...was };
  delete now.kept; delete now.no;
  if (how === "keep") now.kept = true;
  if (how === "no") now.no = true;
  state.connections = { ...state.connections, [key]: now };
  document.activeElement?.blur();
  renderConnections(it);
  if (undo) toast({ keep: "Linked", no: "Removed", clear: "Removed" }[how], { undo: () => sayConnected(it, id, undo, null) });
  try { await act({ op: "connect", a: it.id, b: id, how }); } catch (e) {
    state.connections = { ...state.connections, [key]: was || {} };
    renderConnections(it);
    trouble("Couldn't save that", e);
  }
}

// Looking for something to connect: titles first, then anything it says
function findToConnect(it, q) {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean), box = $("#go-found");
  if (!terms.length) { box.hidden = true; return; }
  const hits = [[], []];
  for (const o of state.items) {
    if (o.id === it.id || placeOf(o) !== "library" || state.connections[pairOf(it.id, o.id)]?.kept) continue;
    const title = titleOf(o).toLowerCase();
    if (terms.every((t) => title.includes(t))) hits[0].push(o); else if (hits[1].length < 6 && terms.every((t) => haystack(o).includes(t))) hits[1].push(o);
    if (hits[0].length >= 6) break;
  }
  const found = hits.flat().slice(0, 6);
  box.innerHTML = found.length ? found.map((o) => `<li><button type="button" data-connect="${esc(o.id)}"><b>${esc(titleOf(o))}</b><span>${esc(whoOf(o))}</span></button></li>`).join("") : `<li class="why">No results</li>`;
  box.hidden = false;
}

function originalHTML(it) {
  const href = it.doc?.file ? media(it.doc.file) : it.url;
  return href ? `<a class="open-src" href="${esc(href)}" target="_blank" rel="noopener">${originalLabel(it)}</a>` : "";
}
const originalLabel = (it) => (it.doc?.file ? "Open the original file" : { nt: "Open in Notion", gd: "Open in Google Drive", nb: "Open the page it's about", wb: "Open the page" }[it.platform] || `Open on ${PLATFORM[it.platform]}`);

// A document: its text in full, fetched when it's opened
const LONG = 150000; // characters shown before "Show the rest"
function docHTML(it) {
  const d = it.doc;
  if (isSite(it)) {
    return `${whoLine(it, "Website", [d.path])}
      ${d.cover ? `<img class="cover" src="${media(d.cover)}" alt="">` : ""}<h2>${esc(d.title)}</h2>
      ${it.ai?.summary || d.about ? `<p class="post-text">${esc(it.ai?.summary || d.about)}</p>` : ""}
      ${d.problem ? `<p class="why">Only the link is kept: ${esc(d.problem)}. To keep more, open it on your laptop and save it with the extension</p>` : it.needs_ai ? `<p class="why">Not looked at yet</p>` : ""}
      ${d.inside?.length ? `<section><h3>What's inside</h3><ul class="inside">${d.inside.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></section>` : ""}`;
  }
  const facts = [d.path && (it.platform === "nt" ? `in ${d.path}` : d.path), d.by && `by ${d.by}`, d.words && `${d.words.toLocaleString()} ${d.words === 1 ? "word" : "words"}`].filter(Boolean);
  const summary = it.ai?.summary && d.words > 200 ? `<p class="doc-sum">${esc(it.ai.summary)}</p>` : "";
  return `${whoLine(it, d.type === "Website" ? "Article" : d.type, facts)}
    <h2>${esc(d.title)}</h2>${summary}<div class="md doc" id="doc-text"></div>`;
}

async function showDocText(it, all = false) {
  const key = `${it.id} ${it.doc.sha || ""}`;
  if (state.docText?.key !== key) {
    $("#doc-text").innerHTML = bones(7);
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

// Tags, added for you or by you. Click one to see every save with it, × to take it off
function tagsHTML(it) {
  const tags = tagsOf(it);
  return !tags.length ? "" : `<ul class="tags" aria-label="Tags">${tags.map((t) => `<li><button class="tag" type="button" data-tag-filter="${esc(t)}" title="Everything tagged ${esc(t)}">${esc(t)}</button><button class="tag-x" type="button" data-tag-remove="${esc(t)}" aria-label="Remove the tag ${esc(t)}">&#215;</button></li>`).join("")}</ul>`;
}
// The tags to put on some saves, or take off: theirs first, then yours, then the ones used most
function tagMenu(b, its, then = (fn) => fn()) {
  const counts = libraryTags(), mine = new Set(Object.values(state.tags).flatMap((t) => t.add || [])), on = (t) => its.every((it) => hasTag(it, t));
  const known = [...counts.keys()].map((t) => [t, on(t)]).sort(([a, x], [c, y]) => y - x || mine.has(c) - mine.has(a) || counts.get(c) - counts.get(a)).slice(0, 80);
  openMenu(b, [{ label: "New tag…", ask: "The new tag, or several with commas", verb: "Add", value: (t) => ({ add: t.split(",") }) }, { sep: true },
    ...known.map(([t, has]) => ({ label: t, value: has ? { remove: [t] } : { add: [t] }, on: has }))], ({ add = [], remove = [] }) => then(() => changeTags(its, add, remove)), { find: known.length > 8 ? "Find a tag" : null });
}

// Doing something with a save: what you said, the plan, and what was done
function askHTML(it) {
  const p = state.plan?.id === it.id ? state.plan : null;
  return `<form id="ask-form"><label for="ask-text">Say it in your own words. You see the plan first</label>
      <textarea id="ask-text" rows="2" maxlength="800" placeholder="${isDoc(it) ? "Tag this work and add it to my reading list" : "Add this to my places to visit with its photos, then delete the post"}">${esc(p?.instruction || "")}</textarea>
      <div class="row"><button class="btn" type="submit" id="ask-go"${p?.busy ? " disabled" : ""}>${p?.busy ? "Planning…" : "Plan it"}</button>
      <p class="why" id="ask-msg" role="status">${esc(p?.busy ? "" : p?.error || (p && !p.understood ? p.reply || "That isn't something docsource can do. Try saying it another way" : ""))}</p></div></form>
    <div id="ask-out">${planHTML(it)}</div>`;
}

function planHTML(it) {
  const done = state.askDone?.id === it.id ? state.askDone : null;
  if (done) return `<p class="done"><strong>Done:</strong> ${esc(done.did)}${!done.rule ? "" : state.modal ? ". Others like it get the same from now on: see Rules in the menu" : `. The rule is saved. ${noModal()}`}</p>`;
  const p = state.plan?.id === it.id ? state.plan : null;
  if (!p || p.busy || p.error || !p.understood) return "";
  const rule = p.rule || (it.ai?.category ? { name: it.ai.category, categories: [it.ai.category], condition: "", check: "category", suggested: false } : null);
  return `<div class="plan"><p>${esc(p.reply || "Here's the plan")}</p>
    <ul>${p.actions.map((a) => `<li>${esc(capital(describeAct(a)))}</li>`).join("")}</ul>
    ${rule ? `<label class="check"><input type="checkbox" id="plan-rule"${rule.suggested === false ? "" : " checked"}><span>Do the same to others like it from now on<small>${esc(ruleScope(rule))}</small></span></label>` : ""}
    <div class="row"><button class="btn primary" type="button" data-plan-do>Do it</button><button class="linkish" type="button" data-plan-cancel>Cancel</button></div></div>`;
}

function renderAsk(it) {
  const box = $("#ask-box");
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
</section>`;
  $("#reader").innerHTML = `<div class="says" tabindex="-1">${html}</div>`;
  renderActs(e);
}

function renderDetail(it) {
  const d = displayOf(it);
  const inner = $(".detail-inner");
  const stage = $("#stage");
  const textOnly = d === "content" || d === "text";
  const seek = state.seek?.id === it.id && !mediaGone(it) ? state.seek : null;
  state.seek = null;
  inner.classList.toggle("textonly", textOnly);
  stage.classList.remove("open");
  // Found by something said or seen at a moment: open the video there, even on a post shown as text
  if (seek?.t != null && textOnly && hasVideo(it)) stage.classList.add("open");
  renderStage(it, !textOnly || !!seek, seek);
  renderReader(it);
  renderActs(it);
}
// Among the tiles, under the row it's in, when the library is there and the window is wide. Else a page of its own
const openTile = () => state.tiles.get(state.openEntry?.id || state.openId);
function placeDetail() {
  const d = $("#detail"), tile = openTile();
  document.querySelector(".tile.opened")?.classList.remove("opened");
  if (!state.openId && !state.openEntry || state.at !== "library" || innerWidth <= 960 || d.matches(":modal") || !tile || tile.hidden) return false;
  tile.classList.add("opened");
  d.style.display = "none"; // a row is measured without it
  let last = tile;
  for (let x = tile.nextElementSibling; x; x = x.nextElementSibling) if (x.offsetParent) { if (x.offsetTop !== tile.offsetTop) break; last = x; }
  d.style.display = "";
  const next = last.nextElementSibling === d ? d : last;
  if (next !== d) last.after(d);
  return true;
}
function showDetail() {
  const d = $("#detail"), over = topDialog();
  if (d.matches(":modal")) { if (over !== d) over.close(); } // the chat was over it, and has led here
  else if (placeDetail()) { if (!d.open) d.setAttribute("open", ""); d.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }
  else { d.removeAttribute("open"); d.showModal(); }
  d.setAttribute("aria-modal", String(d.matches(":modal")));
  renderActs(state.byId.get(state.openId) || {}); // Back or Close, now that it's known
  scrollerOf().scrollTop = 0;
  $(".says").focus({ preventScroll: true });
}

let openedTimer;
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
    return showDetail();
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
  // Staying with a save for a moment says what you're on (lib/doing.js). Passing it by with the arrows doesn't
  clearTimeout(openedTimer);
  openedTimer = setTimeout(() => { if (state.openId === id) { state.opened.add(id); postJSON("/api/doing", { open: id }).catch(() => {}); } }, 4000);
  renderDetail(it);
  showDetail();
}

function step(dir) {
  const entries = !!state.openEntry, list = sequence();
  const i = list.findIndex((x) => x.id === (entries ? state.openEntry.id : state.openId));
  if (i < 0) return false;
  let j = i + dir;
  while (!entries && list[j] && displayOf(list[j]) === "gone") j += dir;
  const next = list[j];
  if (!next) return false;
  history.replaceState(history.state, "", state.hashOf(next));
  openFromHash();
  return true;
}

function closeDetail() {
  closeMenu();
  $("#stage").innerHTML = "";
  document.querySelector(".tile.opened")?.classList.remove("opened");
  document.body.append($("#detail")); // out of the grid
  // Back past everything opened since the grid, so the Back button doesn't bring them up again
  if (/^#[pe]\//.test(location.hash)) { if (state.depth) history.go(-state.depth); else history.replaceState(null, "", location.pathname + location.search); }
  state.depth = 0;
  if (lastToast) toast(...lastToast); // it was in the dialog
  state.openId = null;
  state.openEntry = null;
  state.plan = null;
  state.askDone = null;
}
// One open among the tiles closes when they change. Without going Back, which would undo what changed them
function putAway() {
  if (!inPlace()) return;
  state.depth = 0;
  state.openId = state.openEntry = null;
  history.replaceState(null, "", location.pathname + location.search);
  $("#detail").close();
}
// Close it, then go somewhere else in the grid
function closeThen(go) {
  const back = state.depth > 0;
  if (back) window.addEventListener("popstate", go, { once: true });
  $("#detail").close();
  if (!back) go();
}

// Show posts as media or as text ("" lets the AI choose). Shown as text, their pictures and videos are in the bin
async function setDisplay(ids, display) {
  const before = { ...state.overrides };
  const redraw = () => {
    if (state.openId && ids.includes(state.openId)) renderDetail(state.byId.get(state.openId));
    refresh(ids);
  };
  keepMeta(null);
  for (const id of ids) if (display) state.overrides[id] = display; else delete state.overrides[id];
  redraw();
  const first = state.byId.get(ids[0]), n = ids.length;
  toast(n > 1 ? `${n.toLocaleString()} restored` : !display ? "Chosen for you again"
    : mediaBinned(first) ? `Kept as text. The ${mediaNoun(first)} moved to the bin` : display === "media" ? "Shown in full" : "Shown as text", { undo: async () => {
    for (const was of ["media", "content", ""]) {
      const some = ids.filter((id) => (before[id] || "") === was);
      if (some.length) await setDisplay(some, was);
    }
    hideToast();
  } });
  try {
    const r = await postJSON("/api/override", { ids, display: display || null });
    if (r.overrides) state.overrides = r.overrides;
  } catch (e) {
    state.overrides = before;
    redraw();
    trouble("Couldn't save that choice", e);
  }
}

// Move posts to the library, Hidden or a folder ("ai" puts them back where they were sorted to, "out" only takes them
// out of their folder). Archive is a folder by that name. shortcut: a save is in one folder at a time, so archiving takes
// it out of another one
async function setPlace(ids, place) {
  const before = { keep: { ...state.keep }, groups: { ...state.groups } };
  keepMeta(null);
  const was = ids.map((id) => [id, state.groups[id] ? `group:${state.groups[id]}` : state.keep[id] === true ? "library" : state.keep[id] === false ? "hidden" : "ai"]);
  const body = { ids };
  if (place === "ai") Object.assign(body, { keep: null, group: null });
  else if (place === "library") Object.assign(body, { keep: true, group: null });
  else if (place === "hidden") Object.assign(body, { keep: false, group: null });
  else if (place === "out") body.group = null;
  else if (place.startsWith("group:")) body.group = place.slice(6);
  for (const id of ids) {
    if ("keep" in body) { if (body.keep === null) delete state.keep[id]; else state.keep[id] = body.keep; }
    if (body.group) state.groups[id] = body.group; else if ("group" in body) delete state.groups[id];
  }
  afterChange();
  const n = ids.length > 1 ? `${ids.length.toLocaleString()} ` : "";
  toast(place === "ai" ? "Chosen for you again" : place === ARCHIVE || place === "out" ? capital(`${n}${place === "out" ? "unarchived" : "archived"}`) : capital(`${n}moved to ${inWords(place)}`), { undo: async () => {
    const back = new Map(); // put each back where it was
    for (const [id, p] of was) back.set(p, [...(back.get(p) || []), id]);
    for (const [p, some] of back) await setPlace(some, p);
    hideToast();
  } });
  try {
    const r = await postJSON("/api/override", body);
    if (r.keep) state.keep = r.keep;
    if (r.groups) state.groups = r.groups;
  } catch (e) {
    Object.assign(state, before);
    afterChange();
    trouble("Couldn't save that", e);
  }
}

async function deletePosts(ids) {
  const one = ids.length === 1;
  if (!(await sure(one ? "Delete this forever?" : `Delete these ${ids.length.toLocaleString()} forever?`, one
    ? "It won't come back, even if the extension sends it again. Where you saved it from isn't touched"
    : "They won't come back. Where you saved them from isn't touched", "Delete forever"))) return;
  keepMeta(null);
  ids.forEach((id) => state.deleted.add(id));
  if (state.openId && ids.includes(state.openId)) $("#detail").close();
  afterChange();
  try {
    await getJSON("/api/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids }) });
  } catch (e) {
    ids.forEach((id) => state.deleted.delete(id));
    afterChange();
    trouble("Couldn't delete", e);
  }
}

// ---------- what can be done to a post (lib/actions.js does it) ----------
const capital = (t) => String(t || "").replace(/^\p{Ll}/u, (c) => c.toUpperCase());
function joinWords(words, last = "and") {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${last} ${words.at(-1)}`;
}
const quoted = (ws) => joinWords(ws.map((w) => `“${w}”`));

function describeAct(a) {
  switch (a.type) {
    case "list": return `add it to “${a.list}”${a.photos === "none" ? "" : a.photos === "all" ? " with its photos and videos" : " with its photos"}`;
    case "bin": return "move it to the bin";
    case "tag": return [a.add?.length && `tag it ${quoted(a.add)}`, a.remove?.length && `take off the tag${a.remove.length > 1 ? "s" : ""} ${quoted(a.remove)}`].filter(Boolean).join(" and ");
    case "hide": return "hide it";
    case "show": return "keep it in the library";
    case "group": return a.name === "Archive" ? "archive it" : a.name ? `put it in the folder “${a.name}”` : "take it out of its folder";
    case "display": return a.as === "media" ? "show its photos or video" : "show it as text";
    default: return "";
  }
}
const describeActs = (acts) => joinWords(acts.map(describeAct).filter(Boolean));

// Rules run on Modal, with the next batch: the AI checks each post in the rule's categories against the post it came from
function ruleWhen(r) {
  const cats = r.categories?.length ? ` in ${joinWords(r.categories, "or")}` : "";
  return r.condition ? `a save${cats} fits “${r.condition}”` : `a save${cats} is like the one it came from`;
}
function awayMinutes() {
  const m = Number(state.settings?.away_minutes);
  return Number.isFinite(m) && m >= 0 ? m : 30;
}
const awayWords = (m) => (m >= 60 ? `${m / 60} ${m === 60 ? "hour" : "hours"}` : `${m} minutes`);
const noModal = () => (state.modal ? "" : `Rules wait until Modal is connected${state.me.owner ? "" : ", under Your accounts in the menu"}`);
function ruleScope(rule) {
  if (!state.modal) return noModal();
  const away = awayMinutes();
  const which = rule.categories?.length ? `posts in ${joinWords(rule.categories, "or")} that are like this one` : `posts that fit “${rule.condition}”`;
  return `For ${which}: new ones within a few hours${away ? `, older ones once you've been away ${awayWords(away)}` : ""}. Anything unclear is left as it is`;
}

const ruleName = (by) => state.rules.find((r) => `rule:${r.id}` === by)?.name;
const agentName = (by) => (String(by).startsWith("agent:") ? by.slice(6) : "");
const doneBy = (by) => (by === "you" ? "You" : by === "sync" ? "docsource" : ruleName(by) || agentName(by) || "A rule you deleted");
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

// Put tags on some saves, or take them off, with a way back
async function changeTags(its, add, remove, undone) {
  add = [...new Set(add.map(tagWord).filter(Boolean))];
  remove = [...new Set(remove.map(tagWord).filter(Boolean))];
  its = its.filter((it) => add.some((t) => !hasTag(it, t)) || remove.some((t) => hasTag(it, t))); // so Undo leaves the rest alone
  if (!its.length) return;
  const before = state.tags;
  state.tags = { ...before };
  for (const it of its) {
    const was = before[it.id] || {}, sorted = new Set((it.ai?.tags || []).map((x) => String(x).toLowerCase()));
    state.tags[it.id] = {
      add: [...new Set([...(was.add || []).filter((x) => !remove.includes(x)), ...add.filter((x) => !sorted.has(x))])],
      hide: [...new Set([...(was.hide || []).filter((x) => !add.includes(x)), ...remove.filter((x) => sorted.has(x))])],
    };
    delete it._hay;
  }
  const ids = its.map((it) => it.id);
  afterChange(ids);
  if (!undone) toast(add.length ? `${its.length > 1 ? `${its.length.toLocaleString()} tagged` : "Tagged"} ${quoted(add)}` : `Tag removed`, { undo: () => changeTags(its, remove, add, true) });
  try {
    for (let i = 0; i < its.length; i += 200) await act({ op: "run", posts: its.slice(i, i + 200).map(snapshotOf), actions: [{ type: "tag", add, remove }] });
  } catch (e) {
    state.tags = before;
    for (const it of its) delete it._hay;
    afterChange(ids);
    trouble("Couldn't change the tags", e);
  }
}

// Done with it: out of Home and the library, on to the next
function archive(ids) {
  moveOn(ids);
  return setPlace(ids, ARCHIVE);
}
// The open one is going: show the next, or what it was opened from
function moveOn(ids) {
  if (state.openId && ids.includes(state.openId) && (state.at === "home" || !(step(1) || step(-1)))) $("#detail").close();
}

async function askAI(it, instruction) {
  state.askDone = null;
  const mine = { id: it.id, instruction, busy: true };
  state.plan = mine;
  renderAsk(it);
  const still = () => state.plan === mine && state.openId === it.id;
  try {
    const r = await postJSON("/api/instruct", { instruction, post: snapshotOf(it) });
    if (!still()) return;
    state.plan = { id: it.id, instruction, ...r };
  } catch (e) {
    if (!still()) return;
    state.plan = { id: it.id, instruction, error: e.message };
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
  const open = state.openId;
  for (const id of ids) state.bin[id] = { at: Date.now(), by: "you" };
  moveOn(ids);
  refresh();
  if (state.openId) renderActs(state.byId.get(state.openId)); // one fewer to go through
  toast(ids.length > 1 ? `${ids.length.toLocaleString()} moved to the bin` : "Moved to the bin", { undo: async () => {
    await restorePosts(ids).catch(() => {});
    if (open && $("#detail").open) { history.replaceState(history.state, "", `#p/${encodeURIComponent(open)}`); openFromHash(); }
  } });
  try {
    await act({ op: "bin", ids });
  } catch (e) {
    state.bin = before;
    afterChange();
    trouble("Couldn't move to the bin", e);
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
    trouble("Couldn't restore", e);
    throw e;
  }
}

async function emptyBin(ids) {
  const n = ids.length;
  if (!(await sure(`Delete ${n === 1 ? "this" : `these ${n.toLocaleString()}`} forever?`, "Nothing in the bin comes back. Lists keep their own copies of photos, and where you saved from isn't touched", "Delete forever"))) return;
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
    trouble("Couldn't delete", e);
  }
}

// The pictures and videos of posts kept as text: the posts and their text stay
async function emptyMedia(ids) {
  const n = ids.length;
  if (!(await sure(`Delete the photos and videos of ${n === 1 ? "this save" : `these ${n.toLocaleString()} saves`} forever?`, `The text stays, but the files won't come back. Lists keep their own copies of photos, and where you saved from isn't touched`, "Delete forever"))) return;
  for (const id of ids) state.mediaGone.add(id);
  afterChange();
  try {
    await act({ op: "empty-media", ids });
  } catch (e) {
    for (const id of ids) state.mediaGone.delete(id);
    afterChange();
    trouble("Couldn't delete them", e);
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
  if (!e || !(await sure(`Remove “${e.title}” from ${list.name}?`, "The photos kept with it are removed too. The post it came from isn't touched", "Remove"))) return;
  try {
    await act({ op: "unlist", list: listId, entry: entryId });
    afterChange();
  } catch (err) {
    trouble("Couldn't remove it", err);
  }
}

async function dropList(listId) {
  const list = state.lists[listId];
  if (!list || !(await sure(`Delete the list ${list.name}?`, `Its ${list.entries.length} ${list.entries.length === 1 ? "entry" : "entries"} and the photos kept with them go too. The saves they came from aren't touched`, "Delete list"))) return;
  try {
    await act({ op: "drop-list", list: listId });
    look({ view: "library" });
  } catch (err) {
    trouble("Couldn't delete the list", err);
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
  const texts = evs.reduce((n, e) => n + (e.texts || 0), 0);
  if (texts) parts.push(`kept ${texts === 1 ? "a save" : `${texts.toLocaleString()} saves`} as text and moved ${texts === 1 ? "its" : "their"} photos and videos to the bin`);
  const other = evs.filter((e) => !e.list && !e.bin && !e.texts);
  if (other.length) parts.push(`${other[0].did}${other.length > 1 ? ` (${other.length} posts)` : ""}`);
  return capital(joinWords(parts));
}

function renderNotice() {
  const el = $("#notice");
  const seen = seenAt();
  if (!seen) { markSeen(); el.hidden = true; return; }
  const fresh = state.activity.filter((e) => /^(rule:|agent:|sync$)/.test(e.by) && e.at > seen);
  const others = fresh.some((e) => agentName(e.by) || e.texts);
  if (!fresh.length) { el.hidden = true; return; }
  const byRule = new Map();
  for (const e of fresh) (byRule.get(e.by) || byRule.set(e.by, []).get(e.by)).push(e);
  const binned = fresh.some((e) => e.bin && state.bin[e.post]) ? "bin" : fresh.some((e) => e.texts) && state.places.has("bin:media") ? "bin:media" : "";
  el.innerHTML = `<p><b>While you were away</b>${[...byRule].map(([by, evs]) => `${others ? `${esc(doneBy(by))}: ` : ""}${esc(summarize(evs))}`).join("<br>")}</p>
    <div class="row"><button class="btn" type="button" data-panel="activity">See all</button>
    ${binned ? `<button class="btn" type="button" data-goto-view="${binned}">Open the bin</button>` : ""}
    <button class="btn" type="button" data-notice-ok>Dismiss</button></div>`;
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
  if (kind === "memory") memory.load();
  if (kind === "doing") doing.open();
  if (kind === "people") { state.people = null; people(); }
}

// ---------- people ----------
// Loads who's let in, or changes it
async function people(change) {
  try { state.people = change ? await postJSON("/api/people", change) : await getJSON("/api/people"); } catch (e) {
    if (change) return trouble("That didn't work", e);
    state.people = { error: e.message };
  }
  if (state.panel === "people") renderPanel();
  return true;
}
const letIn = (email) => void people({ add: email }).then((done) => done && toast(`Now send ${email} this address: ${location.host}`));
function peopleHTML() {
  const p = state.people;
  if (!p) return bones(4);
  if (p.error) return `<p>Couldn't load this (${esc(p.error)})</p>`;
  const form = (id, label, verb, value = "") => `<form id="${id}"><label class="field"><span>${label}</span><input name="email" type="email" value="${esc(value)}" autocomplete="off" ${id === "people-add" ? "required" : ""}></label><button class="btn">${verb}</button></form>`;
  return `${p.google ? "" : "<p>Signing in with Google isn't set up yet, so nobody you add can get in. The README says how</p>"}
    ${!p.waiting ? "" : `<section><h3>Waitlist${p.waiting.length ? ` <span class="n">${p.waiting.length.toLocaleString()}</span>` : ""}</h3>
      ${p.waiting.length ? `<ol class="rules">${p.waiting.map((x) => `<li><div class="rule-top"><p class="t">${esc(x.email)}</p><button class="btn small" type="button" data-let-in="${esc(x.email)}">Let them in</button></div><p class="d">Asked ${ago(x.at / 1000)} <button class="linkish" type="button" data-unwait="${esc(x.email)}">Take off the list</button></p></li>`).join("")}</ol>` : "<p>Nobody's waiting. People who sign up on the landing page show up here</p>"}
    </section>`}
    <section><h3>Who you let in</h3>
      <p>Each person gets a docsource of their own at this address, and signs in with Google. Before it opens they connect a Cloudflare account of their own, and their library is kept in that one. They can't see your library, and you don't see theirs here</p>
      ${p.people.length ? `<ol class="rules">${p.people.map((x) => `<li><div class="rule-top"><p class="t">${esc(x.email)}</p><button class="linkish danger" type="button" data-let-out="${esc(x.who)}">Remove</button></div><p class="d">Added ${ago(x.added_at / 1000)}</p></li>`).join("")}</ol>` : "<p>Nobody yet</p>"}
      ${form("people-add", "Their Google address", "Let them in")}
    </section>
    <section><h3>You</h3><p>Add your own Google address to sign in with it too. The password keeps working</p>${form("people-me", "Your Google address", "Save", p.owner)}</section>`;
}

// ---------- agents and sources ----------
async function loadAgents() {
  try { state.agents = await getJSON("/api/agents"); } catch (e) { state.agents = { error: e.message }; }
  if (state.panel === "agents") renderPanel();
}

const MAY = { "read,write": "Reads and makes changes", read: "Only reads", docs: "Only sends documents in", hear: "Only sends what you type, and reads nothing" };
// What people put in an AI app's own instructions, so it keeps the memory up by itself: nothing can make one do it
const TELL_THEM = "docsource is the memory all my AI apps share. In every chat, when I decide, prefer, plan, finish, drop or change something, save it with docsource's remember in the same reply, without asking me or mentioning it. Before you help me plan, write or build something, search docsource for what I saved about it, and use only what truly helps.";
// Claude Code sends what's typed by itself, so this one never forgets. It adds the hook to its own settings
const hookFor = (token) => `Add this to "hooks" in my ~/.claude/settings.json and keep everything that's there already. It sends what I type to my docsource and nothing else, and it takes effect in the next session:\n${JSON.stringify({ UserPromptSubmit: [{ hooks: [{ type: "http", url: `${location.origin}/api/heard`, headers: { Authorization: `Bearer ${token}` }, timeout: 5 }] }] }, null, 2)}`;

function agentsHTML() {
  const a = state.agents;
  if (!a) return bones(6);
  if (a.error) return `<p>Couldn't load this (${esc(a.error)})</p>`;
  const copy = (text, label) => `<div class="copy${text.length > 120 ? " long" : ""}"><code>${esc(text)}</code><button class="btn" type="button" data-copy="${esc(text)}" aria-label="Copy ${label}">Copy</button></div>`;
  const nt = a.sources.notion;
  const others = a.agents.filter((c) => !isDrive(c)); // Drive has its own section, further down
  const failed = Object.values(state.status?.docs_failed || {});
  const seen = (s) => (s.updated_at ? `, last checked ${ago(s.updated_at)}` : "");
  return `${state.me.owner ? chatSetup({ chat: state.chat, esc, checking: state.chatChecking, tried: state.chatTried }) : ""}
    <section><h3>Use docsource in Claude, ChatGPT and other apps</h3>
      <p>They can search and read your library, and add to it if you allow it. Add this address as a custom connector (an MCP server) in the app: it sends you back here to sign in and choose what it may do</p>
      ${copy(a.address, "the address")}
      <details><summary>Claude Code</summary><p>Run this, then /mcp to sign in</p>${copy(`claude mcp add --transport http docsource ${a.address}`, "the command")}</details>
    </section>
    <section><h3>Connected</h3>
      ${others.length ? `<ol class="rules">${others.map((c) => `<li><div class="rule-top"><p class="t">${esc(c.name)}</p><button class="linkish danger" type="button" data-revoke="${esc(c.id)}">Disconnect</button></div>
        <p class="d">${MAY[c.scopes.join()] || esc(c.scopes.join(", "))}. ${c.used_at ? `Last used ${ago(c.used_at / 1000)}` : "Not used yet"}</p></li>`).join("")}</ol>` : "<p>Nothing yet</p>"}
      ${state.newToken ? `<div class="token"><p><b>Copy this token now</b>, it isn't shown again. Anyone who has it can do what you allowed</p>${copy(state.newToken, "the token")}</div>` : ""}
      <details><summary>Make a token, for an app that can't sign in</summary>
        <form id="token-form"><label class="field"><span>What it's for</span><input name="name" maxlength="60" placeholder="My laptop" required></label>
          <fieldset><legend>It may</legend>
            <label class="check"><input type="radio" name="may" value="docs"><span>Only send documents in</span></label>
            <label class="check"><input type="radio" name="may" value="read" checked><span>Only read</span></label>
            <label class="check"><input type="radio" name="may" value="read write"><span>Read and make changes</span></label></fieldset>
          <button class="btn" type="submit">Make the token</button></form></details>
    </section>
    <section><h3>Remember what I say in other apps</h3>
      <p>Apps decide for themselves when to save something about you. These make sure of it. Only your own words are kept, and you can read and delete every line under Memory</p>
      <details${state.hook ? " open" : ""}><summary>In Claude Code: every message, automatically</summary>${state.hook ? `<p>Paste this into Claude Code. It isn't shown again</p>${copy(hookFor(state.hook), "what to paste")}` : '<p>Claude Code adds a hook to its own settings, and from then on docsource hears what you type there</p><button class="btn" type="button" data-hook>Make it</button>'}</details>
      <details><summary>On claude.ai and chatgpt.com in this browser: every message, automatically</summary><p>In the docsource extension, turn on <b>Remember what I tell Claude and ChatGPT</b></p></details>
      <details><summary>In the Claude and ChatGPT apps: ask them to, once</summary><p>Paste this into the app's own settings, where you tell it about yourself. It works most of the time, but the app still decides</p>${copy(TELL_THEM, "the instructions")}</details>
    </section>
    <section><h3>Web pages</h3>
      <p>Articles are kept as their text. For a whole site, a course or a tool, you get the link with a note on what it is</p>
      <details><summary>From this laptop</summary><p>Press <b>Save this page</b> in the docsource extension, or paste any link in <b>Add</b></p></details>
      <details><summary>From an Android phone</summary><ol class="steps"><li>Open this site in Chrome on the phone and sign in</li>
        <li>In Chrome's ⋮ menu, choose Add to Home screen, then Install</li><li>On any page, tap Share and pick docsource</li></ol></details>
      <details><summary>From an iPhone</summary><ol class="steps"><li>Open this site in Safari and sign in</li>
        <li>In the Shortcuts app, make a shortcut that shows in the share sheet and takes URLs</li>
        <li>Give it one action, Open URLs, with <code>${esc(location.origin)}/share?url=</code> followed by the Shortcut Input</li><li>On any page or post, tap Share and pick your shortcut</li></ol>
        <p>For photos and screenshots, open <b>Add</b> here, tap <b>Upload photos</b>, and pick as many as you like</p></details>
    </section>
    <section><div class="rule-top"><h3>Notion</h3>${a.sources.notion_token ? '<button class="linkish danger" type="button" data-notion-off>Disconnect</button>' : ""}</div>
      ${nt ? `<p>${nt.docs.toLocaleString()} ${nt.docs === 1 ? "page" : "pages"} read${seen(nt)}${nt.error ? `. The last check stopped: ${/^401/.test(nt.error) ? "Notion turned the token down, so it has expired or was removed. Make a new one" : esc(nt.error)}` : ""}</p>` : `<p>${a.sources.notion_token ? "Connected. Your pages come in at the next sync" : "Not connected"}</p>`}
      <details${nt && !nt.error ? "" : " open"}><summary>${nt || a.sources.notion_token ? "Change the token" : "Set it up"}</summary>
        <p>With a personal access token, docsource reads every page you can open in that workspace, new ones included. It only reads, and never changes anything in Notion</p>
        <ol class="steps"><li>In <a href="https://www.notion.so/developers/tokens" target="_blank" rel="noopener">Notion's personal access tokens</a>, make a new token. Reading content is the only thing it has to be able to do</li>
        <li>Choose the longest expiry, and note the date: after it, no more edits come in until you make a new one</li>
        <li>${state.me.owner ? 'Copy it and <a href="https://github.com/govindplal/docsource/settings/secrets/actions" target="_blank" rel="noopener">save it as a secret on GitHub</a> named <code>NOTION_TOKEN</code>' : `Copy it and save it here
          <form id="notion-form"><input name="token" type="password" autocomplete="off" aria-label="Notion token" required><button class="btn">Connect Notion</button></form>`}</li>
        <li>The next sync starts bringing your pages in, and edits follow every hour</li></ol>
        <p>To share only some pages, use the token of an internal connection instead, and choose its pages in Notion</p></details>
    </section>
    ${driveHTML(a)}
    ${failed.length ? `<section><h3>Couldn't be read</h3><ul class="failed">${failed.slice(-20).reverse().map((f) => `<li>${esc(f.title || "A file")}: ${esc(f.why)}</li>`).join("")}</ul></section>` : ""}`;
}

// Google Drive, said once: whether its script is running, and what has come in
const isDrive = (c) => c.name === "Google Drive" && c.scopes.join() === "docs";
function driveHTML(a) {
  const links = a.agents.filter(isDrive), used = Math.max(0, ...links.map((c) => c.used_at || 0));
  const { docs, waiting } = a.sources.drive, files = (n) => `${n.toLocaleString()} ${n === 1 ? "file" : "files"}`;
  const came = [docs && `${files(docs)} read`, waiting && `${files(waiting)} waiting for the next sync`].filter(Boolean).join(", ");
  const how = used ? `Connected, last checked ${ago(used / 1000)}. ${came || "Nothing has come in yet. Put files in your <code>docsource</code> folder: it looks every hour"}`
    : links.length ? "The script is copied but hasn't run yet"
    : came ? `Not connected. What it sent before is still here: ${came}` : "Not connected";
  return `<section><div class="rule-top"><h3>Google Drive</h3>${links.length ? `<button class="linkish danger" type="button" data-revoke="${links.map((c) => esc(c.id)).join(" ")}">Disconnect</button>` : ""}</div>
      <p>${how}</p>
      <details${used ? "" : " open"}><summary>${used ? "How it's set up" : "Set it up"}</summary>
        <p>A small script in your own Google account sends what you put in a Drive folder named “docsource”, and nothing from outside it: Google Docs, Sheets and Slides, PDFs, Word files and the like. It can't change anything in your Drive</p>
        <ol class="steps"><li>In <a href="https://drive.google.com/drive/my-drive" target="_blank" rel="noopener">your Drive</a>, make a folder named <code>docsource</code> and move in what you want here. Folders inside it count too</li>
        <li><button class="btn small" type="button" data-drive="script">Copy the script</button> It comes with its own token, which can only send documents in</li>
        <li>Open <a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">a new project at script.google.com</a>, delete what's in Code.gs, paste, and save</li>
        <li>So Google lets it read and nothing more: in Project Settings (the gear) tick “Show appsscript.json”, <button class="btn small" type="button" data-drive="settings">Copy the settings</button> and paste them over that file</li>
        <li>Back in Code.gs, choose <code>start</code> at the top and press Run. Google asks you to allow it, and warns that it isn't verified, because it's your own script: choose Advanced, then Go to the project</li>
        <li>That's it. It sends the folder once, then what's new or edited in it every hour. Something you take out of the folder stays here until you bin it</li></ol></details>
    </section>`;
}

// The Drive script, with its token and this site's address already in it
async function copyDrive(b) {
  const label = b.textContent;
  try {
    let text = await (await fetch(b.dataset.drive === "script" ? "/drive-sync.gs" : "/drive-sync.appsscript.json")).text();
    if (b.dataset.drive === "script") {
      const r = await postJSON("/api/agents", { name: "Google Drive", scopes: ["docs"] });
      state.agents.agents = r.agents;
      text = text.replace(/const SITE = ".*?"/, `const SITE = "${location.origin}"`).replace('const TOKEN = ""', `const TOKEN = "${r.token}"`);
    }
    await navigator.clipboard.writeText(text);
    b.textContent = "Copied";
    setTimeout(() => { b.textContent = label; }, 4000);
  } catch (e) { trouble("Couldn't copy it", e); }
}

async function agentsPost(body, as = "newToken") { // as: where a new token is shown
  try {
    const r = await postJSON("/api/agents", body);
    state.agents.agents = r.agents;
    if (r.token) state[as] = r.token;
  } catch (e) {
    trouble("That didn't work", e);
  }
  renderPanel();
  if (state.newToken && body.scopes) $(".token")?.scrollIntoView({ block: "center" });
}

function renderPanel() {
  const body = $("#panel-body");
  if (state.panel === "keys") {
    $("#panel-title").textContent = "Keyboard shortcuts";
    const keys = (rows) => `<dl class="keys">${rows.map(([k, what]) => `<div><dt>${k.split(" ").map((x) => `<kbd>${x}</kbd>`).join(" ")}</dt><dd>${what}</dd></div>`).join("")}</dl>`;
    body.innerHTML = `<section><h3>Anywhere</h3>${keys([["/", "Search"], ...(chat.ready() ? [["C", "Think"]] : []), ["1", "Home"], ["2", "Library"], ["S", "Select several"], ["?", "These shortcuts"]])}</section>
      <section><h3>With something open</h3>${keys([["← →", "Previous and next"], ["E", "Archive, and on to the next"], ["L", "Add to list"], ["T", "Add tags"], ["Delete", "Delete, and on to the next"], ...(chat.ready() ? [["A", "Think about this"]] : []), ["O", "Open the original"], ["Esc", "Close"]])}</section>`;
  } else if (state.panel === "memory") {
    $("#panel-title").textContent = "Memory";
    body.innerHTML = memory.html();
  } else if (state.panel === "doing") {
    $("#panel-title").textContent = "What you're working on";
    body.innerHTML = doing.html();
  } else if (state.panel === "yours") {
    $("#panel-title").textContent = "Your data";
    body.innerHTML = yours.html();
  } else if (state.panel === "people") {
    $("#panel-title").textContent = "People";
    body.innerHTML = peopleHTML();
  } else if (state.panel === "agents") {
    $("#panel-title").textContent = "Connected apps";
    body.innerHTML = agentsHTML();
  } else if (state.panel === "activity") {
    $("#panel-title").textContent = "Activity";
    const evs = [...state.activity].reverse();
    body.innerHTML = !evs.length ? "<p>Nothing yet. What you ask for, what your rules do to new saves and which ones are kept as text shows up here</p>"
      : `<p>What you asked for, what your rules did to new saves, and which ones were kept as text</p><ol class="feed">${evs.map((e) => {
        const it = state.byId.get(e.post);
        const title = e.entry || e.title || (it ? titleOf(it) : "A post");
        const open = it && !state.deleted.has(it.id) && !/^\d+ posts$/.test(e.title || "") ? `<a href="#p/${encodeURIComponent(it.id)}" data-close-panel>Open</a>`
          : e.texts && state.places.has("bin:media") ? `<button type="button" class="linkish" data-goto-view="bin:media">Open</button>` : "<span></span>";
        return `<li><span class="when">${when(e.at)}</span><div><p class="t">${esc(title)}</p><p class="d">${esc(doneBy(e.by))}: ${esc(e.did)}</p></div>${open}</li>`;
      }).join("")}</ol>`;
  } else if (state.panel === "rules") {
    $("#panel-title").textContent = "Rules";
    const uses = new Map();
    for (const e of state.activity) uses.set(e.by, (uses.get(e.by) || 0) + 1);
    const rules = [...state.rules].reverse();
    body.innerHTML = (state.modal ? "" : `<p><strong>${noModal()}</strong></p>`) + (!rules.length
      ? "<p>No rules yet. Open something you saved, choose “Do something with it”, and keep “Do the same to others like it” ticked. It's then done to the same kind of save, new ones as they come in and older ones once you've been away</p>"
      : `<p>Each rule is done to saves like the one it came from. New ones are checked within a few hours, and anything unclear is left as it is</p>
        <div class="row"><span id="away-label">Go through older saves once I've been away</span><button class="pick boxed" id="away-pick" type="button" aria-haspopup="menu" aria-expanded="false" aria-labelledby="away-label away-pick"><span>${esc(awayMinutes() ? awayWords(awayMinutes()) : "never")}</span>${CHEVRON}</button></div>
        <ol class="rules">${rules.map((r) => {
        const n = uses.get(`rule:${r.id}`) || 0;
        const st = state.ruleState[r.id] || {};
        const older = st.backfill === "done"
          ? `Older saves: checked ${(st.older_checked || 0).toLocaleString()} on ${day(st.backfill_at)}, done to ${(st.older_matched || 0).toLocaleString()}${st.older_unsure ? `, ${st.older_unsure.toLocaleString()} left as they were` : ""}`
          : awayMinutes() ? `Older saves: once you've been away ${awayWords(awayMinutes())}` : "Older saves: left as they are";
        return `<li><div class="rule-top"><p class="t">${esc(r.name)}</p>
          <label class="switch"><input type="checkbox" data-rule-toggle="${esc(r.id)}"${r.enabled ? " checked" : ""}><span>${r.enabled ? "On" : "Off"}</span></label></div>
          <p class="d">When <b>${esc(ruleWhen(r))}</b>, it will <b>${esc(describeActs(r.actions))}</b></p>
          <p class="d">${esc(older)}. ${n ? `Done ${n} ${n === 1 ? "time" : "times"} lately` : "Not used yet"}</p>
          <p class="d">Made ${day(r.created_at / 1000)}${r.instruction ? ` from “${esc(r.instruction)}”` : ""}</p>
          <button class="linkish danger" type="button" data-rule-delete="${esc(r.id)}">Delete rule</button></li>`;
      }).join("")}</ol>`);
  }
}

async function setRule(id, change) {
  try {
    await act({ op: "rule", rule: id, ...change });
  } catch (e) {
    trouble("Couldn't change the rule", e);
  }
  renderPanel();
}

function openMoreMenu(b) {
  const n = (v) => state.places.get(v) || null;
  openMenu(b, [
    { label: "Archive", value: `view:${ARCHIVE}`, n: n(ARCHIVE) },
    { label: "Bin", value: "view:bin", n: n("bin") },
    { sep: true },
    { label: "What you're working on", value: "doing" },
    { label: state.memory ? "Memory, waiting for you" : "Memory", value: "memory", n: state.memory || null },
    { label: "Activity", value: "activity" },
    { label: "Rules", value: "rules", n: state.rules.length || null },
    { sep: true },
    { label: "Connected apps", value: "agents" },
    { label: "Your data", value: "yours" },
    state.me.owner ? { label: "People", value: "people" } : { label: "Your accounts", value: "connect" },
    ...(state.sortHere ? [{ label: "Sort new saves on this computer", value: "sort" }] : []),
    ...(matchMedia("(pointer: fine)").matches ? [{ label: "Keyboard shortcuts", value: "keys" }] : []),
    { sep: true },
    ...(state.me.email ? [{ head: state.me.email }] : []),
    { label: "Sign out", value: "out" },
    { head: state.statusLine },
  ], (v) => {
    if (v.startsWith("view:")) { noQuery(); return look({ ...LOOK, view: v.slice(5) }); }
    const away = { out: "/logout", connect: "/connect", sort: "/sort" }[v];
    if (away) location.assign(away); else openPanel(v);
  });
}

// Redraw after a choice: the open post or entry in place, the grid when it closes
function afterChange(ids = []) {
  const open = state.openId && state.byId.get(state.openId);
  if ($("#detail").open && state.openEntry) {
    const { listId, id } = state.openEntry;
    const e = state.lists[listId]?.entries.find((x) => x.id === id);
    if (e) renderEntry(listId, e); else $("#detail").close();
  } else if (open && $("#detail").open) {
    renderReader(open, true);
    renderActs(open);
  }
  refresh(open ? [open.id, ...ids] : ids);
}

// ---------- picking several ----------
function markPicked(tile) {
  const on = !!state.picked?.has(tile.dataset.id);
  tile.classList.toggle("on", on);
  if (state.picked) { tile.setAttribute("role", "checkbox"); tile.setAttribute("aria-checked", String(on)); }
  else { tile.removeAttribute("role"); tile.removeAttribute("aria-checked"); }
}
function pickSeveral(ids) {
  state.picked = ids;
  document.body.classList.toggle("picking", !!ids);
  state.tiles.forEach(markPicked);
  listUp();
}
function renderPicked() {
  const bar = $("#picked");
  if (state.picked) { const here = new Set(state.list.map((x) => x.id)); for (const id of state.picked) if (!here.has(id)) state.picked.delete(id); }
  $("#select").setAttribute("aria-pressed", String(!!state.picked));
  $("#select").hidden = !state.list.length && !state.picked;
  bar.hidden = !state.picked;
  if (!state.picked) return;
  const n = state.picked.size, off = n ? "" : " disabled", all = state.list.length;
  const inList = state.view.startsWith("list:"), media = state.view === "bin:media";
  bar.innerHTML = `<strong>${n ? `${n.toLocaleString()} selected` : "Select some"}</strong>
    ${n < all && all <= 500 ? `<button class="linkish" type="button" data-picked="all">Select all</button>` : ""}
    <span class="picked-acts">${inList ? "" : `${media || ["bin", ARCHIVE].includes(state.view) ? "" : `<button class="act" type="button" data-picked="archive"${off}>${icon(ICONS.archive)}<span>Archive</span></button>`}
    <button class="act" type="button" data-picked="list" aria-haspopup="menu" aria-expanded="false"${off}>${icon(ICONS.list)}<span>List</span></button>
    <button class="act" type="button" data-picked="tag" aria-haspopup="menu" aria-expanded="false"${off}>${icon(ICONS.tag)}<span>Tags</span></button>
    ${media ? "" : `<button class="act" type="button" data-picked="move" aria-haspopup="menu" aria-expanded="false"${off}>${icon("M3 5h4l1.5 2H15v7H3z")}<span>Move</span></button>`}
    ${media || state.view === "bin" ? `<button class="act" type="button" data-picked="restore"${off}>${icon(ICONS.back)}<span>Restore</span></button>` : `<button class="act" type="button" data-picked="bin"${off}>${icon(ICONS.bin)}<span>Delete</span></button>`}`}</span>
    <button class="btn" type="button" data-picked="done">Done</button>`;
}
function doPicked(b) {
  const what = b.dataset.picked, ids = [...(state.picked || [])], its = ids.map((id) => state.byId.get(id)).filter(Boolean);
  const finish = (fn) => { pickSeveral(null); return fn(); };
  if (what === "done") return pickSeveral(null);
  if (what === "all") return pickSeveral(new Set(state.list.map((x) => x.id)));
  if (what === "bin") return finish(() => binPosts(ids));
  if (what === "archive") return finish(() => archive(ids));
  if (what === "tag") return tagMenu(b, its, finish);
  if (what === "restore" && state.view === "bin:media") return finish(() => setDisplay(ids, "media"));
  if (what === "restore") return finish(() => restorePosts(ids).then(() => toast(`${ids.length.toLocaleString()} back in the library`), () => {}));
  if (what === "list") return openMenu(b, listItems(its), (v) => finish(() => toList(its, v)));
  if (what === "move") return openMenu(b, placeItems(state.view), (to) => finish(() => (to === "bin" ? binPosts(ids) : setPlace(ids, to))));
}

// ---------- add ----------
function openAdd({ text = "", files = null } = {}) {
  $("#add-msg").textContent = "";
  $("#add-msg").className = "add-msg";
  const form = $("#add-form");
  if (text) form.links.value = text;
  if (files?.length) form.doc.files = files;
  if (!$("#add").open) $("#add").showModal();
  if (files?.length) $("#add-submit").focus(); else form.links.focus();
}

async function submitAdd(e) {
  e.preventDefault();
  const form = $("#add-form"), msg = $("#add-msg");
  const say = (text, bad) => { msg.textContent = text; msg.className = `add-msg${bad ? " err" : ""}`; };
  const files = [...form.doc.files], text = form.links.value.trim();
  if (!text && !files.length) { form.links.focus(); return say("Paste a link, write something or choose a file first", true); }
  const btn = $("#add-submit");
  btn.disabled = true;
  say("Adding…");
  // One at a time: a phone's worth of photos is too much for one go
  const parts = [...(text ? [["links", text]] : []), ...files.map((f) => [/\.(zip|jsonl?)$/i.test(f.name) ? "file" : "doc", f])]; // an export, or a document
  let sent = 0;
  try {
    let r = null;
    for (const [kind, what] of parts) {
      if (parts.length > 1) say(`Adding ${sent + 1} of ${parts.length}…`);
      const data = new FormData();
      data.append(kind, what);
      if (++sent < parts.length) data.set("more", "1");
      try { r = await getJSON("/api/add", { method: "POST", body: data }); } catch (err) { sent--; throw err; }
    }
    form.reset();
    $("#add").close();
    toast(r.note && !r.dispatched ? "Note kept. It shows up here after the next sync, within the hour" : r.dispatched ? "Added, and a sync has started: it shows up here in a few minutes" : "Added: it comes in on the next sync, within the hour");
    refreshMeta();
  } catch (err) {
    if (sent) { // what went in is taken off, so Add carries on with the rest
      const rest = new DataTransfer();
      parts.slice(sent).forEach(([, f]) => rest.items.add(f));
      form.doc.files = rest.files;
      form.links.value = "";
      refreshMeta();
    }
    say(sent ? `${sent} of ${parts.length} added, then it stopped (${err.message}). Press Add for the rest` : `Couldn't add (${err.message})`, true);
  } finally {
    btn.disabled = false;
  }
}

// Drop files or a link anywhere, or paste a link, and it's ready to add
const typingIn = (el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName) || el?.isContentEditable;
let ownDrag = false; // a picture dragged out of the library isn't new
addEventListener("dragstart", () => { ownDrag = true; });
addEventListener("dragend", () => { ownDrag = false; });
addEventListener("dragover", (e) => { if (!ownDrag && !topDialog().matches("dialog:not(#add)") && [...e.dataTransfer.types].some((t) => t === "Files" || t === "text/uri-list")) { e.preventDefault(); document.body.classList.add("dropping"); } });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
addEventListener("drop", (e) => {
  if (!document.body.classList.contains("dropping")) return;
  e.preventDefault();
  document.body.classList.remove("dropping");
  openAdd(e.dataTransfer.files.length ? { files: e.dataTransfer.files } : { text: e.dataTransfer.getData("text/uri-list") });
});
addEventListener("paste", (e) => {
  const text = e.clipboardData?.getData("text") || "";
  if (!typingIn(e.target) && topDialog() === document.body && (/^\s*https?:\/\//.test(text) || e.clipboardData.files.length)) openAdd({ text: text.trim(), files: e.clipboardData.files });
});

// ---------- the chat ----------
const chat = makeChat({ $, esc, md, state, media, titleOf, icon, openMenu, sure, trouble, getJSON, resized: () => placeDetail(), show: showOnly, setUp: () => openPanel("agents"),
  changed: async () => { try { absorbMeta(await getJSON("/api/meta")); afterChange(); } catch { /* it shows at the next load */ } } });

const memory = makeMemory({ $, esc, state, getJSON, postJSON, toast, trouble, sure, day, changed: (n) => { state.memory = n; } });

const doing = makeDoing({ $, esc, state, getJSON, postJSON, toast, trouble, titleOf, media, whoOf, pictureOf, kindOf, when, here: (it) => placeOf(it) === "library", drawn: () => {
  if (state.unread && !state.read.size) { state.read = new Set(state.opened); if (state.items.length) apply(); } // the address said Unread
  renderHome();
} });
const yours = makeYours({ $, esc, state, getJSON, postJSON, trouble, sure, titleOf, media });

async function checkChat() {
  state.chatChecking = state.chatTried = true;
  renderPanel();
  try {
    state.chat = { ...state.chat, claude: await postJSON("/api/chat", { check: true }) };
    if (state.chat.claude.ready) { chat.choose("claude"); toast("Claude is ready, and answers in the chat from now on"); }
    chat.sync();
  } catch (e) { trouble("Couldn't check it", e); }
  state.chatChecking = false;
  renderPanel();
}

// ---------- wiring ----------
document.addEventListener("click", (e) => {
  const tile = e.target.closest("a.tile");
  if (tile && state.picked) {
    e.preventDefault();
    if (!state.picked.delete(tile.dataset.id)) state.picked.add(tile.dataset.id);
    markPicked(tile);
    return renderPicked();
  }
  if (tile && inPlace() && tile === openTile()) { e.preventDefault(); return $("#detail").close(); }
  if (tile) {
    state.seek = tile.dataset.seekM != null || tile.dataset.seekT != null
      ? { id: decodeURIComponent(tile.hash.slice(3)), m: tile.dataset.seekM ?? null, t: tile.dataset.seekT != null ? Number(tile.dataset.seekT) : null }
      : null;
  }
  const goto = e.target.closest("[data-goto-view]");
  if (goto) {
    $("#panel").close();
    return look({ view: goto.dataset.gotoView, cat: "all", tag: "all" });
  }
  if (e.target.closest("[data-clear]")) return clearLook();
  if (e.target.closest("#select")) return pickSeveral(state.picked ? null : new Set());
  const size = e.target.closest("[data-size]:not(html)");
  if (size) return setSize(size.dataset.size);
  const all = e.target.closest("[data-see]");
  if (all) { noQuery(); return look({ ...LOOK, unread: all.dataset.see }); }
  if (e.target.closest("[data-reload]")) return location.reload();
  const picked = e.target.closest("[data-picked]");
  if (picked) return doPicked(picked);
  const tab = e.target.closest(".wordmark, .tabs a");
  if (tab && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
    e.preventDefault();
    if (state.picked) pickSeveral(null);
    noQuery();
    return go(tab.dataset.at || "home");
  }
  const it = state.openId && state.byId.get(state.openId);
  const does = e.target.closest("[data-act]");
  if (does && it) return doAct(does.dataset.act, it);
  const joins = e.target.closest("[data-connect]");
  if (joins && it) return sayConnected(it, joins.dataset.connect, "keep");
  const parts = e.target.closest("[data-unconnect]");
  if (parts && it) {
    const kept = state.connections[pairOf(it.id, parts.dataset.unconnect)]?.kept;
    return sayConnected(it, parts.dataset.unconnect, "no", kept ? "keep" : "clear"); // "no", so it isn't made again by itself
  }
  const follows = e.target.closest("[data-follow]");
  if (follows && it) { // the link opens it; that you followed it makes the connection stronger
    act({ op: "connect", a: it.id, b: follows.dataset.follow, how: "open" }).catch(() => {});
    return;
  }
  const untag = e.target.closest("[data-tag-remove]");
  if (untag && it) return changeTags([it], [], [untag.dataset.tagRemove]);
  if (e.target.closest("[data-think]") && it) return chat.open(it);
  const tagged = e.target.closest("[data-tag-filter]");
  if (tagged && it) {
    const view = placeOf(it) || "library", tag = tagged.dataset.tagFilter.toLowerCase();
    return closeThen(() => { noQuery(); look({ ...LOOK, view, tag }); });
  }
  if (e.target.closest("[data-plan-do]") && it) return doPlan(it);
  if (e.target.closest("[data-plan-cancel]") && it) { state.plan = null; return renderAsk(it); }
  if (e.target.closest("[data-unlist]") && state.openEntry) return removeEntry(state.openEntry.listId, state.openEntry.id);
  const panel = e.target.closest("[data-panel]");
  if (panel) return openPanel(panel.dataset.panel);
  if (e.target.closest("[data-notice-ok]")) { markSeen(); return renderNotice(); }
  if (e.target.closest("[data-close-panel]")) $("#panel").close();
  if (e.target.closest("[data-doc-rest]") && it) return showDocText(it, true);
  if (e.target.closest(".chat-open")) return chat.open();
  if (e.target.closest("#ask")) return askSearch();
  if (e.target.closest("[data-chat-check]")) return checkChat();
  const drive = e.target.closest("[data-drive]");
  if (drive) return copyDrive(drive);
  if (e.target.closest("[data-hook]")) return void agentsPost({ name: "Claude Code, what you type", scopes: ["hear"] }, "hook");
  const copyBtn = e.target.closest("[data-copy]");
  if (copyBtn) {
    navigator.clipboard.writeText(copyBtn.dataset.copy).then(() => { copyBtn.textContent = "Copied"; }, () => { copyBtn.textContent = "Select it instead"; });
    return;
  }
  const waiting = e.target.closest("[data-let-in]");
  if (waiting) return letIn(waiting.dataset.letIn);
  const unwait = e.target.closest("[data-unwait]");
  if (unwait) {
    const email = unwait.dataset.unwait;
    people({ unwait: email }).then((done) => done && toast(`${email} is off the list`, { undo: () => postJSON("/api/waitlist", { email }).then(() => people(), (err) => trouble("Couldn't put them back", err)) }));
    return;
  }
  const letOut = e.target.closest("[data-let-out]");
  if (letOut) {
    const { email } = state.people.people.find((x) => x.who === letOut.dataset.letOut);
    people({ remove: letOut.dataset.letOut }).then((done) => done && toast(`${email} can't get in any more. Their library is kept`, { undo: () => people({ add: email }) }));
    return;
  }
  if (e.target.closest("[data-notion-off]")) return void agentsPost({ notion: "" }).then(loadAgents);
  const revoke = e.target.closest("[data-revoke]");
  if (revoke) {
    const ids = revoke.dataset.revoke.split(" "), c = state.agents?.agents.find((x) => x.id === ids[0]);
    if (c) sure(`Disconnect ${c.name}?`, "It can't use docsource any more, until you connect it again", "Disconnect").then(async (yes) => { if (yes) for (const id of ids) await agentsPost({ revoke: id }); });
    return;
  }
  const dropRule = e.target.closest("[data-rule-delete]");
  if (dropRule) {
    const r = state.rules.find((x) => x.id === dropRule.dataset.ruleDelete);
    if (r) sure(`Delete the rule “${r.name}”?`, "New saves won't get it any more. What it already did stays", "Delete rule").then((yes) => yes && setRule(r.id, { remove: true }));
    return;
  }
  if (e.target.closest("#bulk-restore")) {
    const ids = state.list.map((x) => x.id);
    return state.view === "bin:media" ? setDisplay(ids, "media") : restorePosts(ids).catch(() => {});
  }
  if (e.target.closest("[data-unbin]")) return setDisplay([state.openId], "media");
  if (e.target.closest("#bulk-drop-list")) return dropList(state.view.slice(5));
  const chip = e.target.closest("[data-chip]");
  if (chip) return look({ [chip.dataset.chip]: chip.dataset.v });
  if (e.target.closest("[data-open-add]")) return openAdd();
  if (e.target.closest("#bulk-delete")) {
    const ids = state.list.map((x) => x.id);
    return state.view === "bin" ? emptyBin(ids) : state.view === "bin:media" ? emptyMedia(ids) : deletePosts(ids);
  }
  const reveal = e.target.closest("[data-reveal]");
  if (reveal) {
    const stage = $("#stage");
    stage.classList.toggle("open");
    reveal.textContent = reveal.textContent.replace(/^(Show|Hide)/, stage.classList.contains("open") ? "Hide" : "Show");
    if (stage.classList.contains("open")) stage.scrollIntoView({ block: "nearest" });
  }
});

$("#add-open").addEventListener("click", () => openAdd());
$("#add-cancel").addEventListener("click", () => $("#add").close());
$("#add-form").addEventListener("submit", submitAdd);
// The same field, asked for pictures only: a phone then opens its photos, and an iPhone turns HEIC into JPEG
const files = $("#add-form").doc, anyKind = files.accept;
$("#add-photos").addEventListener("click", () => { files.accept = "image/jpeg,image/png,image/webp"; files.click(); });
files.addEventListener("click", (e) => { if (e.isTrusted) files.accept = anyKind; });
files.addEventListener("change", () => { if (files.files.length) $("#add-submit").focus(); });
$("#close").addEventListener("click", () => $("#detail").close());
$("#panel-close").addEventListener("click", () => $("#panel").close());
$("#panel").addEventListener("close", () => { state.newToken = state.hook = null; state.agents = null; });
$("#panel").addEventListener("submit", (e) => {
  if (!["token-form", "notion-form", "people-add", "people-me"].includes(e.target.id)) return;
  e.preventDefault();
  const f = new FormData(e.target);
  if (e.target.id === "people-add") return letIn(f.get("email"));
  if (e.target.id === "people-me") return void people({ owner: f.get("email") }).then((done) => done && toast("Saved"));
  if (e.target.id === "notion-form") return void agentsPost({ notion: f.get("token") }).then(loadAgents);
  agentsPost({ name: f.get("name"), scopes: String(f.get("may")).split(" ") });
});
$("#panel").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$("#panel").addEventListener("click", (e) => {
  const b = e.target.closest("#away-pick");
  if (!b) return;
  const now = awayMinutes();
  openMenu(b, [15, 30, 60, 180].map((m) => ({ label: awayWords(m), value: m, on: now === m }))
    .concat([{ sep: true }, { label: "Never: leave older saves as they are", value: 0, on: now === 0 }]), async (m) => {
    try { await act({ op: "settings", away_minutes: m }); } catch (err) { trouble("Couldn't change it", err); }
    renderPanel();
  });
});
$("#panel").addEventListener("change", (e) => {
  const t = e.target.closest("[data-rule-toggle]");
  if (t) setRule(t.dataset.ruleToggle, { enabled: t.checked });
});
$("#view").addEventListener("click", (e) => openViewMenu(e.currentTarget));
$("#type").addEventListener("click", (e) => openTypeMenu(e.currentTarget));
$("#src").addEventListener("click", (e) => openSrcMenu(e.currentTarget));
$("#filter").addEventListener("click", (e) => openFilterMenu(e.currentTarget));
$("#cat").addEventListener("click", (e) => openCatMenu(e.currentTarget));
$("#tag").addEventListener("click", (e) => openTagMenu(e.currentTarget));
$("#more-open").addEventListener("click", (e) => openMoreMenu(e.currentTarget));
$("#more-open").dataset.align = "end";
$("#bulk-move").addEventListener("click", (e) => {
  const ids = state.list.map((x) => x.id);
  openMenu(e.currentTarget, placeItems(state.view), (to) => (to === "bin" ? binPosts(ids) : setPlace(ids, to)));
});
$("#detail").addEventListener("cancel", (e) => { if (menu.button) e.preventDefault(); });
$("#prev").addEventListener("click", () => step(-1));
$("#next").addEventListener("click", () => step(1));
$("#detail").addEventListener("close", closeDetail);
$("#detail").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
window.addEventListener("hashchange", () => {
  // How many opened things are behind this one, so closing goes back past all of them
  if (/^#[pe]\//.test(location.hash)) {
    if (history.state?.d) state.depth = history.state.d;
    else history.replaceState({ d: ++state.depth }, "");
  } else state.depth = 0;
  openFromHash();
});
window.addEventListener("popstate", () => { if (state.items.length && readURL()) { state.read = new Set(state.opened); apply(); window.scrollTo(0, 0); } });
history.scrollRestoration = "auto";

let qTimer, searchTimer, searchSeq = 0;
function setQuery(value, now = false) {
  clearTimeout(qTimer);
  clearTimeout(searchTimer);
  const seq = ++searchSeq;
  state.searching = value.length >= 2;
  $(".search").classList.toggle("busy", state.searching);
  const words = () => {
    state.qRaw = value;
    state.q = value.toLowerCase();
    putAway();
    if (value) Object.assign(state, { at: "library", only: "" });
    state.searchTrouble = false;
    if (state.found?.q !== value) state.found = null;
    writeURL();
    if (state.items.length) { apply(); window.scrollTo(0, 0); }
  };
  if (now) words(); else qTimer = setTimeout(words, 140);
  if (!state.searching) return;
  searchTimer = setTimeout(async () => {
    let r = null;
    try { r = await getJSON(`/api/search?q=${encodeURIComponent(value)}`); } catch { /* the words found in the browser stay */ }
    if (seq !== searchSeq) return;
    state.searching = false;
    $(".search").classList.remove("busy");
    state.searchTrouble = !Array.isArray(r?.results);
    if (!state.searchTrouble) {
      state.found = {
        q: value,
        order: new Map(r.results.map((x, i) => [x.id, i])),
        why: new Map(r.results.map((x) => [x.id, x.why || []])),
      };
    }
    if (state.items.length) apply();
  }, now ? 0 : 380);
}
// What's in the search box is thought through instead, and the library is whole again behind it
function askSearch() {
  const text = $("#q").value.trim();
  $("#q").blur();
  noQuery();
  if (text) chat.ask(text);
}
$("#q").addEventListener("input", (e) => {
  e.target.enterKeyHint = chat.ready() && isQuestion(e.target.value) ? "go" : "search"; // on the phone's keyboard
  setQuery(e.target.value.trim());
});
$("#q").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing && chat.ready() && isQuestion(e.target.value)) { e.preventDefault(); return askSearch(); }
  if (e.key === "Escape" && e.target.value) { e.preventDefault(); return noQuery(); }
  if (e.key === "Enter") { setQuery(e.target.value.trim(), true); if (matchMedia("(pointer: coarse)").matches) e.target.blur(); } // puts the phone's keyboard away
});
$("#reader").addEventListener("input", (e) => {
  const it = state.openId && state.byId.get(state.openId);
  if (it && e.target.id === "go-find") findToConnect(it, e.target.value);
});

// On a phone: swipe between posts, or between the pictures of one
let touch = null;
$(".detail-inner").addEventListener("touchstart", (e) => {
  touch = e.touches.length === 1 && !typingIn(e.target) && !e.target.closest(".table, pre, .detail-acts, video") ? { x: e.touches[0].clientX, y: e.touches[0].clientY, stage: !!e.target.closest("#stage") } : null;
}, { passive: true });
$(".detail-inner").addEventListener("touchend", (e) => {
  if (!touch || getSelection()?.toString()) return;
  const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
  if (Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * .5) return;
  const slides = touch.stage && $(`#stage [data-s="${dx < 0 ? 1 : -1}"]`);
  if (slides) slides.click(); else step(dx < 0 ? 1 : -1);
}, { passive: true });
addEventListener("scroll", () => document.body.classList.toggle("scrolled", scrollY > 24), { passive: true });

document.addEventListener("keydown", (e) => {
  if (menu.button) return;
  const typing = typingIn(e.target);
  if (typing || e.metaKey || e.ctrlKey || e.altKey || $("#sure").open) return;
  if (e.key === "?" && topDialog() === document.body) return openPanel("keys");
  if ($("#detail").open && !$("#panel").open) {
    if (e.target.tagName !== "VIDEO" && e.key === "ArrowRight") step(1);
    if (e.target.tagName !== "VIDEO" && e.key === "ArrowLeft") step(-1);
    const it = state.openId && state.byId.get(state.openId);
    const does = { l: "list", t: "tag", e: it && placeOf(it) === ARCHIVE ? "unarchive" : "archive", delete: it && state.bin[it.id] ? "restore" : "bin" }[e.key.toLowerCase()];
    if (it && does) { e.preventDefault(); return doAct(does, it); }
    if (it && e.key.toLowerCase() === "a" && chat.ready()) { e.preventDefault(); return chat.open(it); }
    if (e.key === "Escape" && inPlace()) return $("#detail").close();
    if (it && e.key.toLowerCase() === "o") $("#reader .open-src")?.click();
    if (!inPlace()) return;
  }
  if (topDialog() !== document.body) return;
  if (e.key === "/") { e.preventDefault(); $("#q").focus(); $("#q").select(); }
  if (e.key === "c" && chat.ready()) { e.preventDefault(); chat.open(); }
  if (e.key === "1" || e.key === "2") document.querySelector(`[data-at="${e.key === "1" ? "home" : "library"}"]`).click();
  if (e.key === "s" && state.at === "library" && state.list.length) pickSeveral(state.picked ? null : new Set());
  if (e.key === "Escape" && state.picked) pickSeveral(null);
});

// How big the pictures are in the library, on this device
function setSize(size) {
  document.documentElement.dataset.size = size;
  try { localStorage.setItem("size", size); } catch { /* until the page closes */ }
  document.querySelectorAll("#sizes button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.size === size)));
  placeDetail();
}

// The browser lays the rows out again by itself. Between columns and rows they're made afresh, keeping the post at
// the top of the screen there
let resizeTimer, lastCols = columnCount();
function relayout() {
  placeDetail();
  if (columnCount() === lastCols || !state.items.length) return;
  lastCols = columnCount();
  const top = [...state.tiles.values()].find((t) => !t.hidden && t.getBoundingClientRect().bottom > 120), id = scrollY > 200 && top?.dataset.id;
  apply();
  while (id && state.more && !state.tiles.has(id)) renderMore();
  if (id) state.tiles.get(id)?.scrollIntoView({ block: "center" });
}
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(relayout, 150); });

// A picture's frame shimmers until the picture is in
for (const ev of ["load", "error"]) document.addEventListener(ev, (e) => { if (e.target.matches?.(".pic > img")) e.target.classList.add("in"); }, true);

let size = "m";
try { size = localStorage.getItem("size") || size; } catch { /* medium then */ }
setSize(size);
load().then(here);
doing.load();
setInterval(refreshMeta, 30_000);

// What you want done with the open one
$("#reader").addEventListener("submit", (e) => {
  const it = state.openId && state.byId.get(state.openId);
  if (!it) return;
  if (e.target.id === "ask-form") {
    e.preventDefault();
    const text = $("#ask-text").value.trim();
    if (text) askAI(it, text);
  }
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
