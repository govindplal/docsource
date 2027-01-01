// What you're working on, worked out for you, with the saves that fit it: a strip on the home screen, and a panel with
// the rest: why it thinks so, what you said you'd do, and notifications (functions/api/doing.js, lib/doing.js)

import { bones } from "./loading.js";

const KEPT = "doing"; // the last answer, so the strip is there at once and nothing jumps
const DAY = 86400e3;
const stored = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } return null; };
// The Monday this week began on, in this device's own time
export const weekOf = (at = Date.now()) => { const d = new Date(at); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).getTime(); };

export function makeDoing({ $, esc, state, getJSON, postJSON, toast, trouble, titleOf, media, when, plainHome }) {
  let data = stored(KEPT), failed = "", device = null; // device: whether this one gets notifications, null until known
  const saved = (d) => d.saves.filter((s) => state.byId.has(s.id) && !state.bin[s.id] && !state.deleted.has(s.id));
  const shown = () => state.panel === "doing";
  const draw = () => { strip(); if (shown()) $("#panel-body").innerHTML = html(); };
  const change = async (body, what) => { try { await postJSON("/api/doing", body); return true; } catch (e) { trouble(what, e); return false; } };

  async function load() {
    try { data = await getJSON("/api/doing"); failed = ""; stored(KEPT, data); } catch (e) { failed = e.message; }
    draw();
  }

  // ---------- the strip ----------
  const pictureOf = (it) => { const m = (it.media || [])[0], key = m && (m.thumb || m.poster || (m.type === "image" ? m.key : "")) || it.doc?.cover; return key && state.overrides[it.id] !== "text" ? `<img src="${media(key)}" alt="" loading="lazy" decoding="async">` : ""; };
  const pick = (s) => { const it = state.byId.get(s.id); return `<li><a href="#p/${encodeURIComponent(s.id)}"${shown() ? " data-close-panel" : ""}>${pictureOf(it)}<span><b>${esc(titleOf(it))}</b><span>${esc(s.why)}</span></span></a></li>`; };
  const picks = (d) => `<ul class="fits">${saved(d).map(pick).join("")}</ul>`;
  const words = (list) => list.map((s) => `“${esc(s.text)}”`).join(", ");

  // On Mondays, or the first visit after one: last week's things too, until "Got it"
  function monday() {
    const week = weekOf();
    if (Number(stored("week") || 0) >= week) return "";
    const done = data.said.filter((s) => s.state === "done" && s.closed >= week - 7 * DAY), open = data.said.filter((s) => s.state === "open");
    return `${done.length ? `<p class="week"><b>Done last week:</b> ${words(done.slice(0, 3))}${done.length > 3 ? ` and ${done.length - 3} more` : ""}</p>` : ""}
      ${open.length ? `<p class="week"><b>You said you'd:</b> ${words(open.slice(0, 3))}${open.length > 3 ? ` and ${open.length - 3} more` : ""}</p>` : ""}`;
  }

  function strip() {
    const el = $("#doing"), fits = (data?.doing || []).filter((d) => saved(d).length), first = fits[0];
    el.hidden = !first || !plainHome();
    if (el.hidden) return;
    const week = monday(), now = `<div class="doing-top"><h2>Looks like you're ${esc(first.what)}</h2>
        <div class="row"><button class="linkish" type="button" data-doing-no="${esc(first.id)}">Not this</button>
        <button class="linkish" type="button" data-panel="doing">${fits.length > 1 ? `${fits.length - 1} more` : "See why"}</button>${week ? '<button class="linkish" type="button" data-doing-week>Got it</button>' : ""}</div></div>
      ${week}${picks(first)}`;
    if (el.dataset.was !== now) { el.innerHTML = now; el.dataset.was = now; } // drawn again only when it changed
    const today = new Date().toDateString();
    if (stored("saw") !== today) { stored("saw", today); postJSON("/api/doing", { saw: saved(first).map((s) => s.id) }).catch(() => {}); }
  }

  // ---------- the panel ----------
  const canRing = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const iPhone = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone;
  const ringing = async () => (canRing ? (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) || null : null);

  function html() {
    if (!data) return failed ? `<p>Couldn't load this (${esc(failed)})</p>` : bones(6);
    const open = data.said.filter((s) => s.state === "open"), done = data.said.filter((s) => s.state === "done");
    const said = (s, d, buttons) => `<li><p class="t">${esc(s.text)}</p><p class="d">${d}</p><div class="row">${buttons}</div></li>`;
    const button = (s, to, label) => `<button class="btn small" type="button" data-said="${esc(s.id)}" data-to="${to}">${label}</button>`;
    return `<p>docsource works this out every night from what you tell your AI apps, your documents, and what you ask and open here. You never have to fill it in</p>
      ${data.doing.length ? data.doing.map((d) => `<section><div class="rule-top"><h3>${esc(d.what.replace(/^\p{Ll}/u, (c) => c.toUpperCase()))}</h3><button class="linkish" type="button" data-doing-no="${esc(d.id)}">Not this</button></div>
        ${saved(d).length ? picks(d) : "<p>Nothing you saved fits it well enough today. It looks again every night</p>"}
        <details><summary>Why it thinks so</summary><ul class="because">${d.because.map((b) => `<li>${esc(b)}</li>`).join("")}</ul></details></section>`).join("")
        : "<section><h3>Nothing clear yet</h3><p>It shows up once you've come back to the same thing a few times. Connecting Claude or ChatGPT helps most, under Agents and sources</p></section>"}
      <section><h3>Said, not done yet${open.length ? ` <span class="n">${open.length}</span>` : ""}</h3>
        ${open.length ? `<ol class="rules">${open.map((s) => said(s, `Said ${when(s.at)}`, button(s, "done", "Done") + button(s, "dropped", "Not any more"))).join("")}</ol>` : "<p>When you tell one of your AI apps you'll do something, it waits here until there's a sign that you did</p>"}</section>
      ${done.length ? `<section><h3>Done lately</h3><ol class="rules">${done.slice(0, 20).map((s) => said(s, `${when(s.closed)}. ${esc(s.proof)}`, button(s, "open", "Not done"))).join("")}</ol></section>` : ""}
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
    const b = e.target.closest("[data-doing-no], [data-doing-week], [data-said], [data-ring]");
    if (!b) return;
    if ("doingWeek" in b.dataset) { stored("week", weekOf()); return strip(); }
    if ("ring" in b.dataset) return ring();
    const was = data;
    if (b.dataset.doingNo) {
      const id = b.dataset.doingNo;
      data = { ...data, doing: data.doing.filter((d) => d.id !== id) };
      draw();
      if (await change({ no: id }, "Couldn't change it")) { stored(KEPT, data); toast("It won't guess that again", { undo: async () => { if (await change({ yes: id }, "Couldn't put it back")) load(); } }); } else { data = was; draw(); }
      return;
    }
    const { said, to } = b.dataset, from = data.said.find((s) => s.id === said);
    data = { ...data, said: data.said.map((s) => (s.id === said ? { ...s, state: to, proof: to === "open" ? "" : "You said so", closed: to === "open" ? null : Date.now() } : s)) };
    draw();
    if (await change({ said, state: to }, "Couldn't change it")) { stored(KEPT, data); toast(to === "done" ? "Done" : to === "dropped" ? "Taken off" : "Waiting again", { undo: async () => { if (await change({ said, state: from.state }, "Couldn't put it back")) load(); } }); } else { data = was; draw(); }
  });

  return { load, strip, html, open: async () => { load(); device = !!(await ringing().catch(() => null)); if (shown()) draw(); } };
}
