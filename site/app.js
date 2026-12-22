// docsource front end: loads the library from /api, lays it out, opens posts.

const $ = (s, el = document) => el.querySelector(s);
const state = {
  items: [], overrides: {}, keep: {}, notSaved: new Set(), status: {},
  src: "all", type: "all", q: "", cat: "all", view: "library", groups: {}, deleted: new Set(),
  list: [], rendered: 0, cols: [], openId: null, dirty: false,
};
const PAGE = 40;
const PLATFORM = { x: "X", ig: "Instagram" };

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
  let html = "", list = null, para = [], code = null;
  const inline = (t) => linkify(esc(t))
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\(<a href="([^"]+)"[^>]*>[^<]*<\/a>\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const flushPara = () => { if (para.length) { html += `<p>${inline(para.join(" "))}</p>`; para = []; } };
  const flushList = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const line of lines) {
    if (code !== null) {
      if (/^```/.test(line)) { html += `<pre><code>${esc(code)}</code></pre>`; code = null; } else code += (code ? "\n" : "") + line;
      continue;
    }
    if (/^```/.test(line)) { flushPara(); flushList(); code = ""; continue; }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    const ul = line.match(/^\s*[-*•]\s+(.*)/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)/);
    if (h) { flushPara(); flushList(); html += `<h3>${inline(h[2])}</h3>`; }
    else if (ul || ol) {
      flushPara();
      const kind = ul ? "ul" : "ol";
      if (list !== kind) { flushList(); html += `<${kind}>`; list = kind; }
      html += `<li>${inline((ul || ol)[1])}</li>`;
    } else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line.trim()); }
  }
  if (code !== null) html += `<pre><code>${esc(code)}</code></pre>`;
  flushPara(); flushList();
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
  return it.ai?.title || firstLine(it.text) || firstLine(it.quote?.text) || it.article?.title ||
    (it.author?.handle ? `Post by @${it.author.handle}` : "Saved post");
}

function whoOf(it) {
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
    it.author?.handle, it.author?.name, it.location, ai.title, ai.summary, ai.content,
    ai.transcript, ai.on_screen_text, ai.kind, ai.category, ai.place, ...(ai.tags || []), ...(ai.links || []),
  ].filter(Boolean).join("\n").toLowerCase();
  return it._hay;
}

// Hidden: the AI marked it as just for fun (comedy, dance, memes...), or you hid it yourself
function isHidden(it) {
  const mine = state.keep[it.id];
  if (mine === true || mine === false) return !mine;
  if (state.notSaved.has(it.id)) return true; // not in your Instagram saves (liked, say)
  return it.ai?.useful === false;
}

const categoryOf = (it) => it.ai?.category || "";

// Where a post lives: the library, Hidden, or a group of your own. Deleted posts live nowhere
function placeOf(it) {
  if (state.deleted.has(it.id)) return null;
  const group = state.groups[it.id];
  if (group) return `group:${group}`;
  return isHidden(it) ? "hidden" : "library";
}

const groupNames = () => [...new Set(Object.values(state.groups))].sort((a, b) => a.localeCompare(b));

function matches(it) {
  if (placeOf(it) !== state.view) return false;
  if (state.cat !== "all" && categoryOf(it) !== (state.cat === "none" ? "" : state.cat)) return false;
  if (state.src !== "all" && it.platform !== state.src) return false;
  const d = displayOf(it);
  if (state.type === "video" && !hasVideo(it)) return false;
  if (state.type === "image" && (!hasImage(it) || hasVideo(it))) return false;
  if (state.type === "text" && d !== "text") return false;
  if (state.type === "content" && d !== "content") return false;
  if (state.q) {
    const hay = haystack(it);
    return state.q.split(/\s+/).every((term) => hay.includes(term));
  }
  return true;
}

// ---------- data ----------
async function getJSON(url, opts) {
  const r = await fetch(url, { cache: "no-store", ...opts });
  if (r.status === 401) { location.reload(); throw new Error("signed out"); }
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.json();
}

async function load() {
  try {
    const [index, meta] = await Promise.all([getJSON("/api/items"), getJSON("/api/meta")]);
    state.items = index.items || [];
    state.overrides = meta.overrides || {};
    state.keep = meta.keep || {};
    state.groups = meta.groups || {};
    state.deleted = new Set(meta.deleted || []);
    state.notSaved = new Set(meta.not_saved || []);
    state.status = meta.status || {};
  } catch (e) {
    $("#count").textContent = `Couldn't load the library (${e.message}), reload to try again`;
    return;
  }
  renderStatus();
  apply();
  openFromHash();
}

async function refreshMeta() {
  try {
    const meta = await getJSON("/api/meta");
    const wasRunning = !!state.status?.running;
    state.status = meta.status || {};
    renderStatus();
    // While a sync runs (or just after one), pull in new posts unless a post is open
    if ((state.status.running || wasRunning) && !$("#detail").open && !state.q && window.scrollY < 400) {
      const index = await getJSON("/api/items");
      if ((index.items || []).length !== state.items.length) {
        state.items = index.items || [];
        apply();
      }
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
  const el = $("#status");
  el.textContent = parts.join(", ");
  if (needAI && !jobLive) {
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

// The view menu (Library, Hidden, your groups), the category menu for what's in view, and the
// bar for acting on everything shown in Hidden or a group
function renderMenus() {
  const places = new Map();
  for (const it of state.items) {
    const p = placeOf(it);
    if (p) places.set(p, (places.get(p) || 0) + 1);
  }
  const groups = groupNames();
  if (state.view !== "library" && !places.has(state.view)) state.view = "library";
  const view = $("#view");
  const n = (p) => (places.get(p) || 0).toLocaleString();
  const opts = [new Option(`Library (${n("library")})`, "library"), new Option(`Hidden (${n("hidden")})`, "hidden")];
  const extra = groups.filter((g) => places.has(`group:${g}`));
  if (extra.length) {
    const og = document.createElement("optgroup");
    og.label = "Your groups";
    og.append(...extra.map((g) => new Option(`${g} (${n(`group:${g}`)})`, `group:${g}`)));
    opts.push(og);
  }
  view.replaceChildren(...opts);
  view.value = state.view;
  view.hidden = !places.has("hidden") && !extra.length;

  const counts = new Map();
  let none = 0;
  for (const it of state.items) {
    if (placeOf(it) !== state.view) continue;
    const c = categoryOf(it);
    if (c) counts.set(c, (counts.get(c) || 0) + 1); else none++;
  }
  const select = $("#cat");
  const options = [["all", "All categories"], ...[...counts].sort((a, b) => b[1] - a[1]).map(([c, k]) => [c, `${c} (${k})`])];
  if (none && counts.size) options.push(["none", `Not sorted yet (${none})`]);
  if (state.cat !== "all" && !options.some(([v]) => v === state.cat)) state.cat = "all";
  select.replaceChildren(...options.map(([v, label]) => new Option(label, v, false, v === state.cat)));
  select.hidden = counts.size === 0;
}

function renderBulk() {
  const bar = $("#bulk");
  const n = state.list.length;
  bar.hidden = state.view === "library" || !n;
  if (bar.hidden) return;
  const here = state.view;
  const move = $("#bulk-move");
  const opts = [new Option(`Move these ${n.toLocaleString()} to…`, "")];
  if (here !== "library") opts.push(new Option("Library", "library"));
  if (here !== "hidden") opts.push(new Option("Hidden", "hidden"));
  for (const g of groupNames()) if (`group:${g}` !== here) opts.push(new Option(g, `group:${g}`));
  opts.push(new Option("A new group…", "new"));
  move.replaceChildren(...opts);
  $("#bulk-new").hidden = true;
  $("#bulk-delete").textContent = `Delete these ${n.toLocaleString()} for good`;
}

function apply() {
  renderMenus();
  state.list = state.items.filter(matches);
  state.rendered = 0;
  const grid = $("#grid");
  grid.innerHTML = "";
  state.cols = Array.from({ length: columnCount() }, () => {
    const c = document.createElement("div");
    c.className = "col";
    grid.append(c);
    return c;
  });
  const total = state.items.filter((it) => placeOf(it) === state.view).length, n = state.list.length;
  const what = state.view === "library" ? "saved posts"
    : state.view === "hidden" ? "hidden posts, kept apart from the library"
    : `posts in ${state.view.slice(6)}`;
  $("#count").textContent = !total ? "" :
    n === total ? `${total} ${what}` : `${n} of ${total} ${what}`;
  renderEmpty(total, n);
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
    const tile = buildTile(state.list[i]);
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
  return `<div class="meta"><span class="who">${esc(whoOf(it))}</span>${extra}<span class="plat">${PLATFORM[it.platform]}</span></div>`;
}

function buildTile(it) {
  const a = document.createElement("a");
  a.className = "tile";
  a.href = `#p/${encodeURIComponent(it.id)}`;
  const d = displayOf(it);

  if (d === "gone") {
    a.href = it.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.innerHTML = `<div class="gone"><strong>Couldn't save this post</strong><br>${esc(it.error || "")}<br>Open it on ${PLATFORM[it.platform]} instead</div>`;
    return a;
  }

  if (d === "media") {
    const m = allMedia(it)[0];
    const ratio = m.width && m.height ? Math.min(Math.max(m.height / m.width, 0.5), 1.78) : 1;
    const thumb = media(m.thumb || m.poster || (m.type === "image" ? m.key : ""));
    a.innerHTML = `
      <figure class="frame" style="aspect-ratio: 1 / ${ratio.toFixed(3)}">
        ${thumb ? `<img src="${thumb}" alt="${esc(m.alt || titleOf(it))}" loading="lazy" decoding="async">` : ""}
        ${badge(it)}
      </figure>
      <div class="cap"><p class="title">${esc(titleOf(it))}</p>${metaLine(it)}</div>`;
    return a;
  }

  const turned = d === "content";
  const body = turned ? (it.ai?.summary || firstLine(it.ai?.content, 400)) : (it.text || it.article?.text || "");
  const head = turned ? it.ai?.title : (it.article?.title || "");
  a.innerHTML = `
    <div class="clip ${turned ? "turned" : ""} ${it.quote ? "quoteish" : ""}">
      ${head ? `<h3>${esc(head)}</h3>` : ""}
      ${body ? `<p>${esc(body)}</p>` : ""}
      ${it.quote ? `<p class="q">@${esc(it.quote.author?.handle)}: ${esc(it.quote.text)}</p>` : ""}
      ${metaLine(it, turned ? `<span class="from">${fromLabel(it)}</span>` : "")}
    </div>`;
  return a;
}

// ---------- detail ----------
function slideHTML(m, autoplay) {
  if (m.type === "video") {
    return `<video src="${media(m.key)}" ${m.poster ? `poster="${media(m.poster)}"` : ""} controls playsinline preload="metadata" ${m.gif ? "loop muted autoplay" : ""} ${autoplay ? "data-autoplay" : ""}></video>`;
  }
  return `<img src="${media(m.key)}" alt="${esc(m.alt || "")}">`;
}

function renderStage(it, autoplay) {
  const stage = $("#stage");
  const list = allMedia(it);
  let i = 0;
  const draw = () => {
    stage.innerHTML = `<div class="slide">${slideHTML(list[i], autoplay && i === 0)}</div>` +
      (list.length > 1 ? `<div class="slider-ctl"><button type="button" data-s="-1" aria-label="Previous image or video">&#8249;</button><span>${i + 1} / ${list.length}</span><button type="button" data-s="1" aria-label="Next image or video">&#8250;</button></div>` : "");
    const v = stage.querySelector("video[data-autoplay]");
    if (v) v.play().catch(() => {});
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
  if (ai.tags?.length) html += section("", `<ul class="tags">${ai.tags.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>`);

  let control = "";
  const place = placeOf(it);
  const mine = state.keep[it.id];
  const choices = [["library", "Library"], ["hidden", "Hidden"], ...groupNames().map((g) => [`group:${g}`, g]), ["new", "A new group…"]];
  control += `<div class="row"><label for="place">Keep in</label>
      <select id="place" class="cat boxed">${choices.map(([v, l]) => `<option value="${esc(v)}"${v === place ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>
      <form class="new-group" id="place-new" hidden><input name="group" maxlength="60" placeholder="Group name" aria-label="New group name" required><button class="btn" type="submit">Move</button></form>
      ${mine === true || mine === false || state.groups[it.id] ? `<button class="linkish" type="button" data-place="ai">Use the AI's choice</button>` : ""}</div>`;
  if (state.notSaved.has(it.id) && mine !== true && !state.groups[it.id]) {
    control += `<p class="why">Hidden: it isn't in your Instagram saves, maybe you only liked it</p>`;
  }
  if (ai.category) {
    control += `<p class="why">${esc(ai.category)}${ai.place ? `: ${esc(ai.place)}` : ""}${ai.useful === false ? " (the AI hid it)" : ""}</p>`;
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
  html += `<section>${control}<p class="row" style="margin-top:14px"><a class="open-src" href="${esc(it.url)}" target="_blank" rel="noopener">Open on ${PLATFORM[it.platform]}</a>${it.saved_at ? `<span class="why" style="margin:0">Saved ${day(it.saved_at)}</span>` : ""}</p>
    <p class="row" style="margin-top:14px"><button class="linkish danger" type="button" data-delete>Delete for good</button></p></section>`;

  const reader = $("#reader");
  reader.innerHTML = html;
  reader.scrollTop = 0;
}

function renderDetail(it) {
  const d = displayOf(it);
  const inner = $(".detail-inner");
  const stage = $("#stage");
  const textOnly = d === "content" || d === "text";
  inner.classList.toggle("textonly", textOnly);
  stage.classList.remove("open");
  renderStage(it, !textOnly);
  renderReader(it);
}

function openFromHash() {
  const m = location.hash.match(/^#p\/(.+)$/);
  const dlg = $("#detail");
  if (!m) {
    if (dlg.open) dlg.close();
    return;
  }
  const id = decodeURIComponent(m[1]);
  const it = state.items.find((x) => x.id === id);
  if (!it) return;
  state.openId = id;
  renderDetail(it);
  if (!dlg.open) dlg.showModal();
}

function step(dir) {
  const i = state.list.findIndex((x) => x.id === state.openId);
  let j = i + dir;
  while (state.list[j] && displayOf(state.list[j]) === "gone") j += dir;
  const next = state.list[j];
  if (next) history.replaceState(null, "", `#p/${encodeURIComponent(next.id)}`), openFromHash();
}

function closeDetail() {
  $("#stage").innerHTML = "";
  if (location.hash.startsWith("#p/")) history.replaceState(null, "", location.pathname + location.search);
  state.openId = null;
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
    ? "Delete this post for good? Its media is removed from docsource and it won't come back, even if the extension sends it again. Your save on Instagram or X stays as it is."
    : `Delete these ${ids.length.toLocaleString()} posts for good? Their media is removed from docsource and they won't come back. Your saves on Instagram and X stay as they are.`);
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

// Redraw after a choice: the open post in place, the grid when it closes
function afterChange() {
  const open = state.openId && state.items.find((x) => x.id === state.openId);
  if (open && $("#detail").open) {
    state.dirty = true;
    renderDetail(open);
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
  const files = form.file.files;
  if (!hasLinks && !files.length) {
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
      "Added, and a sync has started: new posts show up here in a few minutes" :
      "Added: they're fetched on the next sync, within the hour";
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
  if (e.target.closest("#bulk-delete")) return deletePosts(state.list.map((it) => it.id));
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
$("#prev").addEventListener("click", () => step(-1));
$("#next").addEventListener("click", () => step(1));
$("#detail").addEventListener("close", closeDetail);
$("#detail").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
window.addEventListener("hashchange", openFromHash);

let qTimer;
$("#q").addEventListener("input", (e) => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => { state.q = e.target.value.trim().toLowerCase(); apply(); }, 140);
});

document.addEventListener("keydown", (e) => {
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
load();
setInterval(refreshMeta, 30_000);

$("#cat").addEventListener("change", (e) => {
  state.cat = e.target.value;
  apply();
});

$("#view").addEventListener("change", (e) => {
  state.view = e.target.value;
  state.cat = "all";
  apply();
  window.scrollTo(0, 0);
});

// Moving everything shown, from Hidden or a group
$("#bulk-move").addEventListener("change", (e) => {
  const to = e.target.value;
  if (!to) return;
  if (to === "new") {
    $("#bulk-new").hidden = false;
    $("#bulk-new input").focus();
    return;
  }
  setPlace(state.list.map((it) => it.id), to);
});
$("#bulk-new").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = e.target.elements.group.value.trim();
  if (name) setPlace(state.list.map((it) => it.id), `group:${name}`);
});

// The post's own "Keep in" menu
$("#reader").addEventListener("change", (e) => {
  if (e.target.id !== "place" || !state.openId) return;
  if (e.target.value === "new") {
    const form = $("#place-new");
    form.hidden = false;
    form.elements.group.focus();
    return;
  }
  setPlace([state.openId], e.target.value);
});
$("#reader").addEventListener("submit", (e) => {
  if (e.target.id !== "place-new" || !state.openId) return;
  e.preventDefault();
  const name = e.target.elements.group.value.trim();
  if (name) setPlace([state.openId], `group:${name}`);
});
