// The chat, beside the library on a wide screen and over it on a phone. Claude answers if it's connected, on your own
// Claude plan, and docsource's own AI does for free when it isn't or can't (functions/api/chat.js). What's said arrives a JSON object a line: words,
// what it's doing, the saves it counted, how it ended.

import { bones } from "./loading.js";

// Typed in the search box, is it a question to answer, or something to find? "how to…" is what saves are called,
// so that's only a question with a question mark
export function isQuestion(text) {
  const t = text.trim().toLowerCase(), n = t.split(/\s+/).length;
  if (n < 3 || /"/.test(t)) return /\?$/.test(t) && n > 1;
  if (/\?$/.test(t)) return true;
  return !/^(how|where|what|when|which) to\b/.test(t) &&
    /^(how|what|what's|whats|which|why|when|where|who|whose|do|does|did|am|is|are|was|were|can|could|should|would|will|have|has|compare|summari[sz]e|count|list|explain|tell)\b/.test(t);
}

// What was counted, in words: "words=pricing&exactly=1" is with exactly “pricing”
export function describe(show) {
  const p = new URLSearchParams(show), sources = { posts: "X and Instagram", documents: "your documents", x: "X", instagram: "Instagram", notion: "Notion", drive: "Drive", uploads: "uploads", notes: "notes", web: "the web" };
  const words = p.get("words")?.replace(/"/g, "").replace(/\s+OR\s+/g, "” or “");
  return [words && `with ${p.has("exactly") ? "exactly " : ""}“${words}”`, p.get("category") && `in ${p.get("category")}`, p.get("tag") && `tagged “${p.get("tag")}”`,
    sources[p.get("source")] && `from ${sources[p.get("source")]}`, p.get("after") && `saved since ${p.get("after")}`, p.get("before") && `saved before ${p.get("before")}`].filter(Boolean).join(", ");
}

export function makeChat(app) {
  const { $, esc, md, state, media, titleOf, icon, openMenu, sure, trouble, getJSON, changed, resized, show, setUp } = app;
  const dlg = $("#chat"), log = $("#chat-log"), form = $("#chat-form"), box = form.elements.message;
  const wide = matchMedia("(min-width: 1000px)");
  let chat = { id: null, title: "", messages: [] }; // messages: { by: "you" | "docsource" | "claude", text, about?, found?, trouble? }
  let about = null; // the save you're asking about
  let busy = null; // stops the answer that's coming
  let doing = "";

  // Who answers: Claude when it's connected and not at its limit, unless you left it out
  let chosen = "claude";
  try { chosen = localStorage.getItem("chat-with") || chosen; } catch { /* Claude then */ }
  const back = () => (state.chat?.claude?.until > Date.now() ? state.chat.claude.until : 0); // when its limit ends
  const canClaude = () => !!state.chat?.claude?.ready && !back();
  const who = () => (state.chat?.claude?.ready && (!state.chat.free || (chosen === "claude" && !back())) ? "claude" : "docsource");
  const NAMES = { docsource: "docsource", claude: "Claude" };
  function choose(name) {
    chosen = name;
    try { localStorage.setItem("chat-with", name); } catch { /* until the page closes */ }
    renderWho();
  }

  const remember = (id) => { try { if (id) localStorage.setItem("chat", id); else localStorage.removeItem("chat"); } catch { /* it just won't reopen */ } };
  const remembered = () => { try { return localStorage.getItem("chat"); } catch { return null; } };

  // ---------- opening ----------
  async function open(save) {
    if (save) about = { id: save.id, title: titleOf(save) };
    if (!dlg.open) {
      if (wide.matches && !document.querySelector("dialog:modal")) { dlg.show(); document.body.classList.add("chatting"); resized(); } else dlg.showModal();
      if (!chat.id && remembered()) await load(remembered(), true);
      render();
    }
    renderAbout();
    if (matchMedia("(pointer: fine)").matches || save) box.focus();
  }
  dlg.addEventListener("close", () => { document.body.classList.remove("chatting"); resized(); });
  wide.addEventListener("change", () => { if (dlg.open) { dlg.close(); open(); } }); // beside it, or over it

  async function load(id, quiet) {
    log.innerHTML = bones(5);
    try {
      chat = await getJSON(`/api/chat?id=${encodeURIComponent(id)}`);
      remember(chat.id);
    } catch (e) {
      remember(null);
      if (!quiet) trouble("Couldn't open that", e);
    }
  }
  function fresh() {
    stop();
    chat = { id: null, title: "", messages: [] };
    remember(null);
    render();
    box.focus();
  }

  // ---------- what it looks like ----------
  // A link to a save opens it here, with its picture
  function own(el, pictures) {
    for (const a of el.querySelectorAll("a[href]")) {
      const at = new URL(a.href, location.href);
      const id = at.origin === location.origin && at.hash.startsWith("#p/") ? decodeURIComponent(at.hash.slice(3)) : null;
      const it = id && state.byId.get(id);
      if (!it) continue;
      a.removeAttribute("target");
      a.setAttribute("href", at.hash);
      a.className = "save";
      const m = it.media?.[0], src = pictures && media(it.doc?.cover || m?.thumb || m?.poster || (m?.type === "image" ? m.key : ""));
      if (src) a.insertAdjacentHTML("afterbegin", `<img src="${esc(src)}" alt="" loading="lazy">`);
    }
  }
  const aboutLine = (a) => `<p class="chat-about">About <a href="#p/${encodeURIComponent(a.id)}">${esc(a.title)}</a></p>`;

  const mixed = () => new Set(chat.messages.map((m) => m.by)).size > 2; // both have answered here: say which one
  const later = (ms) => new Date(ms).toLocaleString([], { ...(ms - Date.now() > 20 * 36e5 ? { weekday: "long" } : {}), hour: "numeric", minute: "2-digit" });
  // Why Claude didn't answer this one
  const why = (i) => `${i.kind === "limit" ? (i.until > Date.now() ? `Your Claude limit is reached until ${later(i.until)}` : "Your Claude limit was reached") : i.kind === "token" ? "Claude didn’t accept your token" : "Claude couldn’t be reached"}, so docsource answered on its own${
    i.kind === "token" ? '. <button type="button" class="linkish" data-panel="agents">Put in a new one</button>' : ""}`;
  const helps = (t) => (t.kind === "token" ? '<button class="btn small" type="button" data-panel="agents">See how to set it up</button>'
    : t.kind === "free" ? (canClaude() ? '<button class="btn small" type="button" data-again="claude">Try Claude instead</button>' : "")
    : t.kind === "limit" ? "" : '<button class="btn small" type="button" data-again>Try again</button>');

  function bubble(m, live) {
    const el = document.createElement("div");
    el.className = `say ${m.by}`;
    if (m.by === "you") el.innerHTML = `<span class="sr">You said</span>${m.about ? aboutLine(m.about) : ""}<p>${esc(m.text)}</p>`;
    else {
      el.innerHTML = `<span class="${mixed() ? "by" : "sr"}">${NAMES[m.by]}${mixed() ? "" : " said"}</span>${m.instead ? `<p class="chat-instead">${why(m.instead)}</p>` : ""}<div class="md">${md(m.text)}</div>`;
      own(el, !live);
      if (m.found?.length) {
        const row = document.createElement("div");
        row.className = "chat-found";
        row.innerHTML = m.found.map((f) => `<button type="button" class="btn small" data-show="${esc(f.show)}">Show the ${f.n.toLocaleString()} ${esc(describe(f.show))}</button>`).join("");
        el.append(row);
      }
    }
    if (m.trouble) el.insertAdjacentHTML("beforeend", `<div class="chat-trouble" role="alert"><p>${esc(m.trouble.v)}${m.trouble.until ? `. They’re back at ${later(m.trouble.until)}, and search still works` : ""}</p>${helps(m.trouble)}</div>`);
    return el;
  }

  function ideas() {
    const n = new Map();
    for (const it of state.items) if (it.ai?.category && it.ai.useful !== false) n.set(it.ai.category, (n.get(it.ai.category) || 0) + 1);
    const most = [...n].filter(([c]) => !/^other/i.test(c)).sort((a, b) => b[1] - a[1])[0]?.[0];
    return [most ? `What do I keep coming back to in “${most}”?` : "What do I keep coming back to?",
      most ? `Where do my saves in “${most}” disagree?` : "What did I save this week?",
      "What did I save and then forget about?"];
  }

  function render() {
    $("#chat-title").textContent = chat.title || "New";
    log.replaceChildren(...chat.messages.map((m) => bubble(m)));
    if (!chat.messages.length) {
      log.innerHTML = `<div class="chat-start"><h2>What's on your mind?</h2>
        <p>Think out loud. Everything you saved is there to think with</p>
        ${ideas().map((q) => `<button type="button" class="idea" data-idea>${esc(q)}</button>`).join("")}</div>`;
    }
    renderDoing();
    log.scrollTop = log.scrollHeight;
  }
  function renderAbout() {
    const el = $("#chat-about");
    el.hidden = !about;
    el.innerHTML = about ? `<span>About <b>${esc(about.title)}</b></span><button type="button" class="x" data-about-off aria-label="Not about this any more">×</button>` : "";
  }
  function renderDoing() {
    $("#chat-doing").textContent = busy ? doing : "";
    dlg.classList.toggle("busy", !!busy);
    const b = $("#chat-send");
    b.innerHTML = busy ? icon("M5 5h8v8H5z") : icon("M9 14.5v-11M4.5 8L9 3.5 13.5 8");
    b.setAttribute("aria-label", busy ? "Stop" : "Send");
  }
  function renderWho() {
    const b = $("#chat-with");
    b.hidden = !state.chat?.free;
    b.querySelector("span").textContent = who() === "claude" ? "Claude, on your plan" : back() && chosen === "claude" ? `docsource, until Claude is back at ${later(back())}` : "docsource, free";
  }
  const grow = () => { box.style.height = "auto"; box.style.height = `${Math.min(box.scrollHeight + 2, 180)}px`; };

  // ---------- talking ----------
  async function send(text) {
    text = text.trim();
    if (!text || busy) return;
    if (!chat.id) { chat = { id: crypto.randomUUID(), title: text.length > 60 ? `${text.slice(0, 60)}…` : text, messages: [] }; remember(chat.id); }
    const here = chat, asked = { by: "you", text, ...(about ? { about } : {}) }, with_ = who(), said = { by: with_, text: "" };
    here.messages.push(asked, said);
    about = null;
    renderAbout();
    busy = new AbortController();
    const mine = busy;
    doing = with_ === "claude" ? "Starting Claude…" : "Thinking…";
    const slow = setTimeout(() => { if (busy === mine && doing === "Starting Claude…") { doing = "Starting Claude. The first message after a while takes a few seconds more…"; renderDoing(); } }, 6000);
    render();
    let el = log.lastElementChild, due = false;
    // Words come faster than the screen draws: draw once a frame, and follow along unless they've scrolled up
    const draw = () => {
      if (due || chat !== here) return;
      due = true;
      requestAnimationFrame(() => {
        due = false;
        if (chat !== here || busy !== mine) return;
        const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
        const next = bubble(said, true);
        el.replaceWith(next);
        el = next;
        if (follow) log.scrollTop = log.scrollHeight;
      });
    };
    let changes = false, ended = false;
    try {
      const r = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, signal: mine.signal,
        body: JSON.stringify({ id: here.id, message: text, about: asked.about, with: chosen, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }) });
      if (r.status === 401) return location.reload();
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `docsource answered ${r.status}`);
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      for (let rest = ""; ;) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (rest + value).split("\n");
        rest = lines.pop();
        for (const e of lines.filter(Boolean).map((l) => JSON.parse(l))) {
          if (e.t === "text") { said.text += e.v; doing = "Writing…"; draw(); }
          else if (e.t === "all") { said.text = e.v; draw(); } // the same words, with its links put right
          else if (e.t === "doing") doing = `${e.v}…`;
          else if (e.t === "who") { // it's someone else after all: from the start
            Object.assign(said, { by: e.v, text: "", ...(e.instead ? { instead: e.instead } : {}) });
            const c = state.chat?.claude;
            if (c && e.until) c.until = e.until;
            if (c && e.instead?.kind === "token") c.ready = false;
            doing = "Thinking…";
            renderWho();
            draw();
          } else if (e.t === "found") said.found = e.v;
          else if (e.t === "error") said.trouble = e;
          else if (e.t === "done") { ended = true; changes = e.changed; if (e.title) here.title = e.title; }
          if (e.t !== "start" && busy === mine) renderDoing();
        }
      }
      if (!ended && !said.trouble) said.trouble = { kind: "busy", v: "The answer was cut off" };
    } catch (e) {
      if (e.name === "AbortError") said.text += said.text ? "\n\n*Stopped*" : "*Stopped*";
      else said.trouble = { kind: "busy", v: e.message };
    } finally {
      clearTimeout(slow);
      if (busy === mine) busy = null;
      if (chat === here) {
        const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
        $("#chat-title").textContent = here.title;
        el.replaceWith(bubble(said));
        renderDoing();
        if (follow) log.scrollTop = log.scrollHeight;
      }
      if (changes) changed(); // it tagged, listed or connected something: show it
    }
  }
  function stop() { busy?.abort(); busy = null; renderDoing(); }

  // ---------- wiring ----------
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy) return stop();
    const text = box.value;
    if (!text.trim()) return box.focus();
    box.value = "";
    grow();
    send(text);
  });
  box.addEventListener("input", grow);
  box.addEventListener("keydown", (e) => {
    // On a phone, Enter is a new line
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer: fine)").matches) { e.preventDefault(); if (!busy) form.requestSubmit(); }
  });
  dlg.addEventListener("keydown", (e) => { if (e.key === "Escape" && !dlg.matches(":modal") && !e.defaultPrevented) dlg.close(); });
  dlg.addEventListener("click", (e) => {
    const idea = e.target.closest("[data-idea]");
    if (idea) return send(idea.textContent);
    const shows = e.target.closest("[data-show]");
    if (shows) { if (dlg.matches(":modal")) dlg.close(); return show(shows.dataset.show); }
    const again = e.target.closest("[data-again]");
    if (again) {
      if (again.dataset.again) choose(again.dataset.again);
      const [asked] = chat.messages.splice(-2);
      about = asked.about || null;
      return send(asked.text);
    }
    if (e.target.closest("[data-about-off]")) { about = null; renderAbout(); box.focus(); }
  });
  $("#chat-close").addEventListener("click", () => dlg.close());
  $("#chat-new").addEventListener("click", fresh);
  $("#chat-pick").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    let chats = [];
    try { chats = (await getJSON("/api/chat")).chats; } catch (err) { return trouble("Couldn't load them", err); }
    if (!chats.length) return openMenu(b, [{ head: "What you think through shows up here" }], () => {});
    openMenu(b, [{ head: "Earlier" }, ...chats.map((c) => ({ label: c.title, value: c.id, on: c.id === chat.id })),
      ...(chat.id && chats.some((c) => c.id === chat.id) ? [{ sep: true }, { label: "Delete this one", value: "delete", danger: true }] : [])], async (v) => {
      if (v !== "delete") { stop(); await load(v); return render(); }
      if (!(await sure("Delete this forever?", "What was said is gone. Anything you tagged, listed or noted from it stays", "Delete forever"))) return;
      try { await getJSON(`/api/chat?id=${encodeURIComponent(chat.id)}`, { method: "DELETE" }); fresh(); } catch (err) { trouble("Couldn't delete it", err); }
    });
  });

  $("#chat-with").addEventListener("click", (e) => openMenu(e.currentTarget, [{ head: "Who answers" },
    { label: state.chat?.claude?.ready ? "Claude, and docsource when it can’t" : "Claude, on your plan (set it up)", value: "claude", on: !!state.chat?.claude?.ready && chosen === "claude" },
    { label: "Only docsource, free", value: "docsource", on: !state.chat?.claude?.ready || chosen === "docsource" }],
  (v) => { if (v === "claude" && !state.chat?.claude?.ready) { if (dlg.matches(":modal")) dlg.close(); return setUp(); } if (state.chat?.claude?.ready) choose(v); }));

  const ready = () => !!(state.chat?.free || state.chat?.claude?.ready);
  return { open, ready, choose, sync: () => { for (const b of document.querySelectorAll(".chat-open")) b.hidden = !ready(); $("#q").placeholder = ready() ? "Search, or think out loud" : "Search"; renderWho(); },
    // A question from the search box: a chat of its own
    async ask(text) { stop(); chat = { id: null, title: "", messages: [] }; about = null; remember(null); await open(); send(text); } };
}

// In Connected apps: how to set it up, or that it's ready. Also where it says plainly that these answers are an AI's
export function chatSetup({ chat: { free, claude: chat } = {}, esc, checking, tried }) {
  const copy = '<div class="copy"><code>claude setup-token</code><button class="btn" type="button" data-copy="claude setup-token" aria-label="Copy the command">Copy</button></div>';
  if (!chat) return `<section><h3>Think, with Claude</h3><p>${free ? "What you read in Think is written by AI. docsource’s own is free. Claude thinks harder: once it’s set up it answers instead, on your own Claude plan" : "Think with Claude about what you saved, on your own Claude plan"}. It needs a Modal account first: see the <a href="https://github.com/govindplal/docsource#chat-with-claude" target="_blank" rel="noopener">README</a></p></section>`;
  return `<section><h3>Think, with Claude</h3>
      <p>${chat.ready ? "Ready. What you read in Think is written by Claude, on your own plan and within its limits. When a limit is reached, docsource’s own free AI answers until it ends" : `${free ? "What you read in Think is written by AI. docsource’s own is free. Claude thinks harder: once it’s set up it answers instead" : "Think with Claude about what you saved"}, on your own Claude plan (Pro or above)`}</p>
      <details${checking || tried ? " open" : ""}><summary>${chat.ready ? "Change the token" : "Set it up"}</summary>
        <ol class="steps"><li>In a terminal on your laptop, run this and allow it in the browser. It needs Claude Code ${copy}</li>
        <li>Copy the token it prints. It works for a year, and it's like a password: whoever has it can use your Claude plan</li>
        <li>In <a href="https://modal.com/secrets" target="_blank" rel="noopener">your Modal secrets</a>, open <code>docsource-claude</code>, paste it as the value of <code>CLAUDE_CODE_OAUTH_TOKEN</code>, and save. It stays in your own Modal account</li>
        <li><button class="btn small" type="button" data-chat-check${checking ? " disabled" : ""}>${checking ? "Checking, up to a minute…" : "Check that it works"}</button>${tried && !chat.ready && !checking ? `<p class="chat-problem" role="alert">${esc(chat.problem)}</p>` : ""}</li></ol></details>
    </section>`;
}
