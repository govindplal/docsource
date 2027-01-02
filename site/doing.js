// What you're working on, worked out for you, with the saves that fit it: most of Home, and a panel with the rest:
// why it thinks so, what you said you'd do, and notifications (functions/api/doing.js, lib/doing.js)

import { bones } from "./loading.js";

const KEPT = "doing"; // the last answer, so Home is there at once and nothing jumps
const DAY = 86400e3;
const stored = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } return null; };
// The Monday this week began on, in this device's own time
export const weekOf = (at = Date.now()) => { const d = new Date(at); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime(); };

export function makeDoing({ $, esc, state, getJSON, postJSON, toast, trouble, titleOf, media, whoOf, pictureOf, kindOf, when, here, drawn }) {
  let data = null, failed = "", device = null; // device: whether this one gets notifications, null until known
  let at = null, asked = false; // which of the things you're doing Home is about, and whether you asked why
  const got = (d) => { data = d; for (const id of d?.opened || []) state.opened.add(id); };
  got(stored(KEPT));
  const saved = (d) => d.saves.filter((s) => state.byId.has(s.id) && here(state.byId.get(s.id)));
  const shown = () => state.panel === "doing";
  const draw = () => { drawn(); if (shown()) $("#panel-body").innerHTML = html(); };
  const change = async (body, what) => { try { await postJSON("/api/doing", body); return true; } catch (e) { trouble(what, e); return false; } };

  async function load() {
    try { got(await getJSON("/api/doing")); failed = ""; stored(KEPT, data); } catch (e) { failed = e.message; }
    draw();
  }

  // ---------- Home ----------
  const fits = () => [...(data?.doing || [])].sort((a, b) => !saved(a).length - !saved(b).length); // those with something to show first
  const current = () => fits().find((d) => d.id === at) || fits()[0];
  const cards = () => (current() ? saved(current()).map((s) => state.byId.get(s.id)) : []);
  const words = (list) => list.map((s) => `“${esc(s.text)}”`).join(", ");
  const short = (what) => what.replace(/^\p{Ll}/u, (c) => c.toUpperCase());

  // What it says, in a few lines, for the big card when it has no picture. A document's text is fetched for that
  const texts = new Map();
  function textOf(it) {
    if (!it.doc?.text || it.doc.words > 5000) return it.ai?.content;
    if (!texts.has(it.id)) {
      texts.set(it.id, "");
      fetch(media(it.doc.text)).then((r) => (r.ok ? r.text() : "")).then((t) => { texts.set(it.id, t); if (t) drawn(); }, () => {});
    }
    return texts.get(it.id);
  }
  const points = (it) => [...String(textOf(it) || "").matchAll(/^\s*[-*•]\s+(.{12,160})$/gm)].map((m) => m[1].replace(/[*_`]|\[([^\]]*)\]\([^)]*\)/g, "$1")).slice(0, 4);
  function card({ id, why }, i) {
    const it = state.byId.get(id), src = pictureOf(it), list = i || src ? [] : points(it);
    return `<a class="card c${i} ${i ? `k-${src ? "picture" : kindOf(it)}` : ""}" href="#p/${encodeURIComponent(id)}">${src ? `<img src="${src}" alt="" decoding="async">` : ""}<span class="in"><h2>${esc(titleOf(it))}</h2>
      <p class="fit">${esc(why)}</p>${list.length > 2 ? `<ul>${list.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : !i && !src && it.ai?.summary ? `<p class="gist-line">${esc(it.ai.summary)}</p>` : ""}<p class="by">${esc(whoOf(it))}</p></span></a>`;
  }

  // On Mondays, or the first visit after one: what you finished last week, until you dismiss it
  function monday() {
    const week = weekOf(), done = data.said.filter((s) => s.state === "done" && s.closed >= week - 7 * DAY && s.closed < week);
    return Number(stored("week") || 0) >= week || !done.length ? "" : `<div class="strip-row"><p><b>You finished these last week</b>${words(done.slice(0, 3))}${done.length > 3 ? ` and ${done.length - 3} more` : ""}</p><button class="btn" type="button" data-doing-week>Dismiss</button></div>`;
  }

  function home() {
    const d = current(), picks = d ? saved(d).slice(0, 3) : [], others = fits().filter((x) => x !== d), open = (data?.said || []).filter((s) => s.state === "open");
    const el = $("#doing"), now = !d ? `<div class="hello"><h1>What's on your mind?</h1>${data ? "<p>Once you've come back to the same thing a few times, what you saved for it shows up here by itself</p>" : ""}</div>`
      : `<div class="hello"><h1>You're ${esc(d.what)}</h1><div class="row"><button class="btn" type="button" data-doing-no="${esc(d.id)}">Not interested</button><button class="btn" type="button" data-doing-why aria-expanded="${asked}">Why am I seeing this?</button></div></div>
        ${asked ? `<ul class="reasons">${d.because.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}
        ${picks.length ? `<div class="cards">${picks.map(card).join("")}</div>` : '<p class="reasons">Nothing you saved fits it yet. It looks again every night</p>'}
        ${others.length ? `<div class="row also"><span>Also working on</span>${others.map((x) => `<button class="pill" type="button" data-doing-at="${esc(x.id)}">${esc(short(x.what))}</button>`).join("")}</div>` : ""}`;
    const said = open[0] ? `<div class="strip-row"><button class="done-it" type="button" data-said="${esc(open[0].id)}" data-to="done" aria-label="Mark as done" title="Mark as done"></button><p><b>${esc(open[0].text)}</b>You said you'd do this, ${when(open[0].at)}</p>
      ${open.length > 1 ? `<button class="btn" type="button" data-panel="doing">${open.length - 1} more</button>` : ""}<button class="btn" type="button" data-said="${esc(open[0].id)}" data-to="dropped">Dismiss</button></div>` : "";
    const all = now + said + (data ? monday() : "");
    if (el.dataset.was !== all) { // drawn again only when it changed
      const key = el.contains(document.activeElement) && Object.keys(document.activeElement.dataset).find((k) => k.startsWith("doing"));
      el.innerHTML = all;
      el.dataset.was = all;
      if (key) el.querySelector(`[data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}]`)?.focus({ preventScroll: true });
    }
    const light = picks.map((s) => pictureOf(state.byId.get(s.id))).find(Boolean), glow = $("#glow");
    if (light && glow.dataset.is !== light) { glow.dataset.is = light; glow.innerHTML = `<img src="${light}" alt="">`; }
    glow.classList.toggle("on", !!light);
    const today = `${new Date().toDateString()} ${d?.id}`;
    if (picks.length && stored("saw") !== today) { stored("saw", today); postJSON("/api/doing", { saw: picks.map((s) => s.id) }).catch(() => {}); }
  }

  // ---------- the panel ----------
  const pick = (s) => { const it = state.byId.get(s.id), src = pictureOf(it); return `<li><a href="#p/${encodeURIComponent(s.id)}" data-close-panel>${src ? `<img src="${src}" alt="" loading="lazy" decoding="async">` : ""}<span><b>${esc(titleOf(it))}</b>${esc(s.why)}</span></a></li>`; };
  const picks = (d) => `<ul class="fits">${saved(d).map(pick).join("")}</ul>`;
  const canRing = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const iPhone = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone;
  const ringing = async () => (canRing ? (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) || null : null);

  function html() {
    if (!data) return failed ? `<p>Couldn't load this (${esc(failed)})</p>` : bones(6);
    const open = data.said.filter((s) => s.state === "open"), done = data.said.filter((s) => s.state === "done");
    const said = (s, d, buttons) => `<li><p class="t">${esc(s.text)}</p><p class="d">${d}</p><div class="row">${buttons}</div></li>`;
    const button = (s, to, label) => `<button class="btn small" type="button" data-said="${esc(s.id)}" data-to="${to}">${label}</button>`;
    return `<p>Worked out every night from what you say in Claude and ChatGPT, your documents, and what you think about and open here. You never have to fill it in</p>
      ${data.doing.length ? data.doing.map((d) => `<section><div class="rule-top"><h3>${esc(short(d.what))}</h3><button class="linkish" type="button" data-doing-no="${esc(d.id)}">Not interested</button></div>
        ${saved(d).length ? picks(d) : "<p>Nothing you saved fits it well enough today. It looks again every night</p>"}
        <details><summary>Why am I seeing this?</summary><ul class="because">${d.because.map((b) => `<li>${esc(b)}</li>`).join("")}</ul></details></section>`).join("")
        : "<section><h3>Nothing clear yet</h3><p>It shows up once you've come back to the same thing a few times. Connecting Claude or ChatGPT helps most, under Connected apps</p></section>"}
      <section><h3>You said you'd do${open.length ? ` <span class="n">${open.length}</span>` : ""}</h3>
        ${open.length ? `<ol class="rules">${open.map((s) => said(s, `Said ${when(s.at)}`, button(s, "done", "Done") + button(s, "dropped", "Dismiss"))).join("")}</ol>` : "<p>When you say you'll do something, here or in Claude or ChatGPT, it waits here until there's a sign that you did</p>"}</section>
      ${done.length ? `<section><h3>Done</h3><ol class="rules">${done.slice(0, 20).map((s) => said(s, `${when(s.closed)}. ${esc(s.proof)}`, button(s, "open", "Not done"))).join("")}</ol></section>` : ""}
      <section><h3>Monday note</h3><p>On Monday morning, a notification with the saves that fit your week. Nothing if none do</p>
        ${iPhone ? "<p>On an iPhone, add docsource to your Home Screen first: in Safari, tap Share, then Add to Home Screen, and open it from there</p>"
          : !canRing ? "<p>This browser can't show notifications</p>" : `<button class="btn" type="button" data-ring>${device ? "Turn off on this device" : "Turn on for this device"}</button>`}</section>`;
  }

  async function ring() {
    try {
      const had = device ? await ringing() : null; // an iPhone only asks right after the tap, so nothing comes before it
      if (had) { await postJSON("/api/doing", { quiet: had.endpoint }); await had.unsubscribe(); } else {
        if ((await Notification.requestPermission()) !== "granted") return toast("Your browser blocks notifications from docsource. Allow them in its settings for this site", { bad: true });
        await navigator.serviceWorker.register("/sw.js");
        const at = await navigator.serviceWorker.ready;
        const key = Uint8Array.from(atob(data.key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
        const sub = await at.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        await postJSON("/api/doing", { ring: sub.toJSON(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      }
      device = !had;
      toast(had ? "No more notifications on this device" : "You'll hear from it on Monday morning");
    } catch (e) { trouble("Couldn't change notifications", e); }
    draw();
  }

  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-doing-no], [data-doing-week], [data-doing-at], [data-doing-why], [data-said], [data-ring]");
    if (!b) return;
    if ("doingWeek" in b.dataset) { stored("week", weekOf()); return home(); }
    if ("doingWhy" in b.dataset) { asked = !asked; return home(); }
    if (b.dataset.doingAt) { at = b.dataset.doingAt; asked = false; home(); return scrollTo(0, 0); }
    if ("ring" in b.dataset) return ring();
    const was = data;
    if (b.dataset.doingNo) {
      const id = b.dataset.doingNo;
      data = { ...data, doing: data.doing.filter((d) => d.id !== id) };
      draw();
      if (await change({ no: id }, "Couldn't change it")) { stored(KEPT, data); toast("You won't see this again", { undo: async () => { if (await change({ yes: id }, "Couldn't put it back")) load(); } }); } else { data = was; draw(); }
      return;
    }
    const { said, to } = b.dataset, from = data.said.find((s) => s.id === said);
    data = { ...data, said: data.said.map((s) => (s.id === said ? { ...s, state: to, proof: to === "open" ? "" : "You said so", closed: to === "open" ? null : Date.now() } : s)) };
    draw();
    if (await change({ said, state: to }, "Couldn't change it")) { stored(KEPT, data); toast(to === "done" ? "Marked as done" : to === "dropped" ? "Dismissed" : "Not done after all", { undo: async () => { if (await change({ said, state: from.state }, "Couldn't put it back")) load(); } }); } else { data = was; draw(); }
  });

  return { load, home, cards, known: () => !!data, html, open: async () => { load(); device = !!(await ringing().catch(() => null)); if (shown()) draw(); } };
}
