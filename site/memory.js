// The Memory panel: what docsource and every agent you connect know about you, why, and what's waiting for you
// to look at (functions/api/memory.js, lib/memory.js)

import { bones } from "./loading.js";

export function makeMemory({ $, esc, state, getJSON, postJSON, toast, trouble, sure, day, changed }) {
  let data = null, found = null, editing = null, busy = false; // found: what a search found, in place of the latest
  const shown = () => state.panel === "memory";
  const draw = () => { if (shown()) { $("#panel-body").innerHTML = html(); changed(data?.waiting.length || 0); } };

  async function load() {
    try { data = await getJSON("/api/memory"); found = null; } catch (e) { data = null; if (shown()) $("#panel-body").innerHTML = `<p>Couldn't load this (${esc(e.message)})</p>`; return; }
    draw();
  }
  async function say(body, failed) {
    try { const r = await postJSON("/api/memory", body); await load(); return r; } catch (e) { trouble(failed, e); return null; }
  }

  const from = (m) => [day(m.at / 1000), m.by === "you" ? "you" : m.by === "chat" ? "said in the chat" : `through ${esc(m.by)}`, m.project && esc(m.project),
    m.until && `${m.until > Date.now() ? "until" : "over since"} ${day(m.until / 1000)}`].filter(Boolean).join(", ");
  const why = (l) => `<details><summary>Why</summary><ul class="because">${l.because.map((m) => `<li>${esc(m.text)} <span>${from(m)}</span></li>`).join("")}</ul></details>`;
  const lines = (title, note, list, more) => (list.length ? `<section><h3>${title}</h3>${note ? `<p>${note}</p>` : ""}<ol class="rules lines">${list.map((l) => `<li><p class="t">${esc(l.text)}</p>${more(l)}</li>`).join("")}</ol></section>` : "");

  const memory = (m) => (editing === m.id
    ? `<li><form data-memory-edit="${m.id}"><textarea name="text" rows="2" maxlength="600" aria-label="Change this memory">${esc(m.text)}</textarea><div class="row"><button class="btn small primary">Save</button><button class="btn small" type="button" data-memory-cancel>Cancel</button></div></form></li>`
    : `<li><p class="t">${esc(m.text)}</p><div class="mem-foot"><span>${from(m)}</span><button class="linkish" type="button" data-memory-change="${m.id}">Edit</button><button class="linkish danger" type="button" data-memory-forget="${m.id}">Forget</button></div></li>`);
  const list = () => { const some = found || data.memories; return some.length ? `<ol class="rules lines">${some.map(memory).join("")}</ol>` : `<p>${found ? "Nothing like that. Try other words" : "Nothing yet"}</p>`; };

  function html() {
    if (!data) return bones(8);
    const known = data.always.length + data.now.length + data.worked_out.length;
    return `<p>${data.total ? "What docsource and the agents you connect know about you. They all start with the summary, and look up the rest when they need it" : "Nothing yet. Tell it something below, or just talk: what you say about yourself in the chat, or to an agent you connected, is remembered"}</p>
      ${data.waiting.length ? `<section class="waiting"><div class="rule-top"><h3>Waiting for you</h3>${data.waiting.length > 1 ? `<button class="btn small primary" type="button" data-memory-keep="">Keep all ${data.waiting.length}</button>` : ""}</div>
        <p>These join the summary when you keep them</p>
        <ol class="rules lines">${data.waiting.map((l) => `<li><p class="t">${esc(l.text)}</p>${l.part === "worked_out" ? '<p class="d">Worked out, nobody said it</p>' : ""}${why(l)}<div class="row"><button class="btn small" type="button" data-memory-keep="${l.id}">Keep</button><button class="btn small" type="button" data-memory-wrong="${l.id}">Not right</button></div></li>`).join("")}</ol></section>` : ""}
      ${lines("Always true", "", data.always, (l) => `${why(l)}<button class="linkish" type="button" data-memory-wrong="${l.id}">Not right</button>`)}
      ${lines("Right now", "The latest, until it changes or its day passes", data.now, (m) => `<p class="d">${from(m)}</p>`)}
      ${lines("Worked out about you", "From separate things you said. Agents are told these are guesses", data.worked_out, (l) => `${why(l)}<button class="linkish" type="button" data-memory-wrong="${l.id}">Not right</button>`)}
      <section><h3>Everything it remembers${data.total ? ` <span class="n">${data.total.toLocaleString()}</span>` : ""}</h3>
        <form id="memory-add"><textarea name="text" rows="2" placeholder="I prefer… I'm working on… One thing a line" aria-label="Tell it something"></textarea><button class="btn small">Remember</button></form>
        ${data.unseen ? `<p class="mem-new">${data.unseen.toLocaleString()} new ${data.unseen === 1 ? "thing" : "things"} to think over. It does that within the hour <button class="linkish" type="button" data-memory-think${busy ? " disabled" : ""}>${busy ? "Thinking…" : "Do it now"}</button></p>` : ""}
        ${data.total > 8 ? '<input id="memory-find" type="search" placeholder="Find a memory" aria-label="Find a memory" autocomplete="off">' : ""}
        <div id="memory-list">${list()}</div>
        ${!found && data.total > data.memories.length ? `<p>The latest ${data.memories.length}. Search for older ones</p>` : ""}
        ${data.total || known ? '<button class="linkish danger" type="button" data-memory-all>Forget everything</button>' : ""}</section>`;
  }

  async function thinkOver() {
    busy = true;
    draw();
    try { for (let more = true; more;) { ({ more } = await postJSON("/api/memory", { think: true })); await load(); } } catch (e) { trouble("Couldn't think it over", e); }
    busy = false;
    draw();
  }

  $("#panel").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!shown() || !b) return;
    const { memoryKeep, memoryWrong, memoryChange, memoryForget } = b.dataset;
    if (memoryKeep != null) return say({ keep: memoryKeep ? [memoryKeep] : data.waiting.map((l) => l.id) }, "Couldn't keep it");
    if (memoryWrong) { if (await say({ wrong: memoryWrong }, "Couldn't change it")) toast("Taken out, and it won't be worked out again", { undo: () => say({ keep: [memoryWrong] }, "Couldn't put it back") }); return; }
    if (memoryChange || "memoryCancel" in b.dataset) { editing = memoryChange || null; $("#memory-list").innerHTML = list(); $("#memory-list textarea")?.focus(); return; }
    if (memoryForget) { const was = await say({ forget: memoryForget }, "Couldn't forget it"); if (was) toast("Forgotten", { undo: () => say({ again: was }, "Couldn't put it back") }); return; }
    if ("memoryThink" in b.dataset) return thinkOver();
    if ("memoryAll" in b.dataset && (await sure("Forget everything?", `All ${data.total.toLocaleString()} memories and the summary are gone for good. What you saved stays`, "Forget everything"))) say({ forget_all: true }, "Couldn't forget it");
  });
  $("#panel").addEventListener("submit", async (e) => {
    const id = e.target.dataset.memoryEdit;
    if (!id && e.target.id !== "memory-add") return;
    e.preventDefault();
    const text = e.target.elements.text.value.trim();
    if (!text) return;
    if (await say(id ? { edit: id, text } : { add: text }, "Couldn't keep it")) { editing = null; draw(); toast(id ? "Changed" : "Remembered"); }
  });
  let timer;
  $("#panel").addEventListener("input", (e) => {
    if (e.target.id !== "memory-find") return;
    clearTimeout(timer);
    const q = e.target.value.trim();
    timer = setTimeout(async () => {
      try { found = q ? (await getJSON(`/api/memory?q=${encodeURIComponent(q)}`)).memories : null; } catch (err) { return trouble("Couldn't search", err); }
      if ($("#memory-find")?.value.trim() === q) $("#memory-list").innerHTML = list();
    }, 300);
  });
  return { load, html };
}
