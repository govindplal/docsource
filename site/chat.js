// The chat with Claude, beside the library on a wide screen and over it on a phone. Claude Code answers on
// your own Modal account and your own Claude plan (functions/api/chat.js, cloud/chat.py). What it says arrives
// a JSON object a line: words, what it's doing, how it ended.

export function makeChat(app) {
  const { $, esc, md, state, media, titleOf, icon, openMenu, sure, trouble, getJSON, changed, resized } = app;
  const dlg = $("#chat"), log = $("#chat-log"), form = $("#chat-form"), box = form.elements.message;
  const wide = matchMedia("(min-width: 1000px)");
  let chat = { id: null, title: "", messages: [] }; // messages: { by: "you" | "claude", text, about?, trouble? }
  let about = null; // the save you're asking about
  let busy = null; // stops the answer that's coming
  let doing = "";

  const remember = (id) => { try { if (id) localStorage.setItem("chat", id); else localStorage.removeItem("chat"); } catch { /* it just won't reopen */ } };
  const remembered = () => { try { return localStorage.getItem("chat"); } catch { return null; } };

  // ---------- opening ----------
  async function open(save) {
    if (save) about = { id: save.id, title: titleOf(save) };
    if (!dlg.open) {
      if (wide.matches) { dlg.show(); document.body.classList.add("chatting"); resized(); } else dlg.showModal();
      if (!chat.id && remembered()) await load(remembered(), true);
      render();
    }
    renderAbout();
    if (matchMedia("(pointer: fine)").matches || save) box.focus();
  }
  dlg.addEventListener("close", () => { document.body.classList.remove("chatting"); resized(); });
  wide.addEventListener("change", () => { if (dlg.open) { dlg.close(); open(); } }); // beside it, or over it

  async function load(id, quiet) {
    try {
      chat = await getJSON(`/api/chat?id=${encodeURIComponent(id)}`);
      remember(chat.id);
    } catch (e) {
      remember(null);
      if (!quiet) trouble("Couldn't open that chat", e);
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

  function bubble(m, live) {
    const el = document.createElement("div");
    el.className = `say ${m.by}`;
    if (m.by === "you") el.innerHTML = `<span class="sr">You said</span>${m.about ? aboutLine(m.about) : ""}<p>${esc(m.text)}</p>`;
    else {
      el.innerHTML = `<span class="sr">Claude said</span><div class="md">${md(m.text)}</div>`;
      own(el, !live);
    }
    if (m.trouble) el.insertAdjacentHTML("beforeend", `<div class="chat-trouble" role="alert"><p>${esc(m.trouble.v)}</p>${m.trouble.kind === "token"
      ? '<button class="btn small" type="button" data-panel="agents">See how to set it up</button>' : '<button class="btn small" type="button" data-again>Try again</button>'}</div>`);
    return el;
  }

  function ideas() {
    const n = new Map();
    for (const it of state.items) if (it.ai?.category && it.ai.useful !== false) n.set(it.ai.category, (n.get(it.ai.category) || 0) + 1);
    const most = [...n].filter(([c]) => !/^other/i.test(c)).sort((a, b) => b[1] - a[1])[0]?.[0];
    return ["What did I save this week, and what's worth my time?",
      most ? `Where do my saves in ${most} agree, and where don't they?` : "What do I keep saving, and why?",
      "Pick a few related saves I never went back to, and help me decide what to do with them"];
  }

  function render() {
    $("#chat-title").textContent = chat.title || "New chat";
    log.replaceChildren(...chat.messages.map((m) => bubble(m)));
    if (!chat.messages.length) {
      log.innerHTML = `<div class="chat-start"><h2>Think it through with Claude</h2>
        <p>It can look through everything you saved, and tag, list, connect or note things when you ask</p>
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
  const grow = () => { box.style.height = "auto"; box.style.height = `${Math.min(box.scrollHeight + 2, 180)}px`; };

  // ---------- talking ----------
  async function send(text) {
    text = text.trim();
    if (!text || busy) return;
    if (!chat.id) { chat = { id: crypto.randomUUID(), title: text.length > 60 ? `${text.slice(0, 60)}…` : text, messages: [] }; remember(chat.id); }
    const here = chat, asked = { by: "you", text, ...(about ? { about } : {}) }, said = { by: "claude", text: "" };
    here.messages.push(asked, said);
    about = null;
    renderAbout();
    busy = new AbortController();
    const mine = busy;
    doing = "Starting Claude…";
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
        body: JSON.stringify({ id: here.id, message: text, about: asked.about }) });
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
          else if (e.t === "doing") doing = `${e.v}…`;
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
    if (e.target.closest("[data-again]")) {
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
    try { chats = (await getJSON("/api/chat")).chats; } catch (err) { return trouble("Couldn't load your chats", err); }
    if (!chats.length) return openMenu(b, [{ head: "Your chats show up here" }], () => {});
    openMenu(b, [{ head: "Your chats" }, ...chats.map((c) => ({ label: c.title, value: c.id, on: c.id === chat.id })),
      ...(chat.id && chats.some((c) => c.id === chat.id) ? [{ sep: true }, { label: "Delete this chat", value: "delete", danger: true }] : [])], async (v) => {
      if (v !== "delete") { stop(); await load(v); return render(); }
      if (!(await sure("Delete this chat?", "What was said is gone for good. Anything it tagged, listed or noted stays", "Delete the chat"))) return;
      try { await getJSON(`/api/chat?id=${encodeURIComponent(chat.id)}`, { method: "DELETE" }); fresh(); } catch (err) { trouble("Couldn't delete it", err); }
    });
  });

  // Only there once it's set up
  return { open, ready: () => !!state.chat?.ready, sync: () => { for (const b of document.querySelectorAll(".chat-open")) b.hidden = !state.chat?.ready; } };
}

// In Agents and sources: how to set it up, or that it's ready
export function chatSetup({ chat, esc, checking }) {
  const copy = '<div class="copy"><code>claude setup-token</code><button class="btn" type="button" data-copy="claude setup-token" aria-label="Copy the command">Copy</button></div>';
  if (!chat) return `<section><h3>Chat with Claude</h3><p>Talk to Claude here about what you saved, on your own Claude plan. It needs a Modal account first: see the <a href="https://github.com/govindplal/docsource#chat-with-claude" target="_blank" rel="noopener">README</a></p></section>`;
  return `<section><h3>Chat with Claude</h3>
      <p>${chat.ready ? "Ready. It answers on your own Claude plan, and uses the same limits as Claude itself" : "Talk to Claude here about what you saved, on your own Claude plan (Pro or above)"}</p>
      ${!chat.ready && chat.problem ? `<p class="chat-problem">${esc(chat.problem)}</p>` : ""}
      <details${chat.ready ? "" : " open"}><summary>${chat.ready ? "Change the token" : "Set it up"}</summary>
        <ol class="steps"><li>In a terminal on your laptop, run this and allow it in the browser. It needs Claude Code ${copy}</li>
        <li>Copy the token it prints. It works for a year, and it's like a password: whoever has it can use your Claude plan</li>
        <li>In <a href="https://modal.com/secrets" target="_blank" rel="noopener">your Modal secrets</a>, open <code>docsource-claude</code>, paste it as the value of <code>CLAUDE_CODE_OAUTH_TOKEN</code>, and save. It stays in your own Modal account</li>
        <li><button class="btn small" type="button" data-chat-check${checking ? " disabled" : ""}>${checking ? "Checking, up to a minute…" : "Check that it works"}</button></li></ol></details>
    </section>`;
}
