// Everything you saved drifts in a tunnel. Each scene calls some of it forward: `want` says which cards, and where.

const $ = (s) => document.querySelector(s);
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), lerp = (a, b, t) => a + (b - a) * t, ease = (t) => t * t * (3 - 2 * t);
const mix = (i, n) => { const s = Math.sin(i * 127.1 + n * 311.7) * 43758.5453; return s - Math.floor(s); }; // the same scatter every time

// ---------- what's been saved ----------
// id: [words, where and when it was saved, picture]
const SAVED = {
  redwoods: ["A walk under the redwoods", "Instagram, in March", "redwoods"], canyon: ["Black Canyon, late afternoon", "X, last year", "canyon"], munnar: ["Leave at five, tea before noon", "Your note in Notion"], badlands: ["Sunset over the badlands", "X, in June", "badlands"],
  biriyani: ["Biriyani, before one. Ask for the date pickle", "Instagram, in May"], coffee: ["Pour, then leave it alone for ten minutes", "A video, last winter"], bread: ["Fold it every half hour, four times", "X, in April"], rice: ["Salt the water first, then taste it", "An article, two years ago"],
  talk: ["Say what you noticed. Then stop talking", "A podcast, in February"], tool: ["Give each tool one job", "Your note in Notion"], step: ["Move one piece, check it still works", "X, in August"], webb: ["How 18 mirrors became one", "A video, last year", "webb"],
  repeat: ["Look again just before you'd forget", "An article, in January"], rover: ["Alone on Mars, still working", "X, in October", "rover"], earth: ["The whole coast in one look", "Instagram, last year", "earth"], bison: ["Three buses away is about right", "X, in May", "bison"],
  above: ["Picture your day from high up", "An article, in July"], aurora: ["Aurora from the space station", "X, last winter", "aurora"], boat: ["The riverboat under a full moon", "Instagram, in autumn", "boat"], rise: ["Home, from the moon", "Instagram, last year", "earthrise"],
  cost: ["Homestay 3,200. Jeep 2,500", "Your sheet in Drive"],
};
const IDS = Object.keys(SAVED), PLACES = [["To go", "redwoods", "canyon", "munnar", "badlands"], ["To cook", "biriyani", "coffee", "bread", "rice"], ["For work", "talk", "webb", "tool", "step"], ["To learn", "repeat", "rover", "earth", "bison"], ["To breathe", "above", "aurora", "boat", "rise"]];
// A moment, what comes to you, the light it brings, and what else you might say that means the same
const MOMENTS = [
  { say: "free saturday, need somewhere quiet", chip: "I need a break", get: ["munnar", "redwoods", "cost"], air: "redwoods", words: "break tired quiet rest weekend saturday sunday away trip travel holiday walk nature escape bored burnt" },
  { say: "hard talk with my manager tomorrow", chip: "Big day tomorrow", get: ["talk", "boat", "above"], air: "moon", words: "talk boss manager meeting tomorrow nervous interview team feedback big day presentation anxious worried" },
  { say: "friends over tonight, what do I make", chip: "What do I cook", get: ["rice", "biriyani", "bread"], air: "moon", words: "cook eat hungry dinner food tonight recipe lunch make friends kitchen coffee breakfast" },
  { say: "stuck on this, and it's late", chip: "I'm stuck at work", get: ["step", "webb", "coffee"], air: "aurora", words: "stuck work project code build bug deadline focus start late office job idea" },
  { say: "I want to learn something new", chip: "", get: ["repeat", "rover", "webb"], air: "aurora", words: "learn study exam remember read curious space stars book course" },
  { say: "it's been a long week", chip: "It's been a long week", get: ["above", "aurora", "rise"], air: "aurora", words: "long week sad low lost small overwhelmed heavy perspective calm breathe sleep stress alone" },
];

const world = $("#world"), TINT = ["", "a", "b", "", "c", "d", "a", "b"];
const cards = Array.from({ length: IDS.length }, (_, n) => { // one of each: a few in sight at a time
  const id = IDS[(n * 8 + Math.floor(n / IDS.length)) % IDS.length], [words, from, pic] = SAVED[id], el = document.createElement("div"), a = n * 2.39996;
  el.className = `card ${pic ? "" : TINT[IDS.indexOf(id) % TINT.length]}`;
  el.innerHTML = `${pic ? `<img src="/landing/${pic}.webp" alt="">` : ""}<p${pic ? "" : ' class="big"'}>${words}</p><small>${from}</small>`;
  world.append(el);
  const far = .8 + mix(n, 2) * .6; // the middle of the tunnel stays clear, for the words
  return { el, id: n < IDS.length ? id : "", x: Math.cos(a) * far, y: Math.sin(a) * far, z: n, r: (mix(n, 3) - .5) * 14, f: 0, want: null, at: null, due: 0 };
});
const byId = Object.fromEntries(cards.filter((c) => c.id).map((c) => [c.id, c]));
$("#air").innerHTML = ["redwoods", "moon", "aurora"].map((n) => `<div data-n="${n}"><img src="/landing/${n}-soft.webp" alt=""></div>`).join("");
const air = (n) => document.querySelectorAll("#air div").forEach((i) => i.classList.toggle("on", i.dataset.n === n));

// ---------- calling things forward ----------
let W = 0, H = 0, w = 260, phone = false, scene = "", now = 0;
function call(spots = {}) { // id: { x, y, s, r }, from the middle of the screen. Anything not named drifts back
  const gap = Math.min(130, 700 / Object.keys(spots).length);
  let k = 0;
  for (const c of cards) {
    const to = spots[c.id];
    if (to) { c.due = now + (c.want ? 0 : k++ * gap); if (c.f < .02) c.at = { ...to }; }
    c.want = to || null;
  }
}
// Three side by side, as large as the space between `top` and `bottom` allows
function three(ids, top, bottom) {
  const tall = (id) => byId[id].el.offsetHeight;
  if (phone) { // one on the left, two beside it, so all three can be read
    const [a, b, c] = [...ids].sort((x, y) => tall(y) - tall(x)), g = 10, s = Math.min(1.08, (W - 40 - g) / (2 * w), (bottom - top - g) / Math.max(tall(a), tall(b) + tall(c)));
    const x = (w * s + g) / 2, mid = (top + bottom) / 2 - H / 2, two = (tall(b) + tall(c)) * s + g;
    return { [a]: { x: -x, y: mid, s, r: -1.5, z: 0 }, [b]: { x, y: mid - two / 2 + tall(b) * s / 2, s, r: 1.5, z: 0 }, [c]: { x, y: mid + two / 2 - tall(c) * s / 2, s, r: 1, z: 0 } };
  }
  const gap = .1, high = Math.max(...ids.map(tall)), wide = w * (3 + gap * 2);
  const s = Math.min(1.25, (bottom - top) / high, (W - 120) / wide), step = w * s * (1 + gap);
  return Object.fromEntries(ids.map((id, k) => [id, { x: (k - 1) * step, y: (top + bottom) / 2 - H / 2 + (k === 1 ? 0 : 8), s, r: (k - 1) * 3, z: k === 1 ? 30 : 0 }]));
}
const under = (name) => { const h = $(`[data-scene="${name}"] .head`), s = getComputedStyle(h).position === "sticky"; return s ? h.offsetHeight + 28 : h.getBoundingClientRect().bottom + scrollY + 22; };

const lines = $("#lines"), labels = $("#labels");
const marks = (on) => { lines.classList.toggle("on", on); labels.classList.toggle("on", on); };
const scenes = {
  hero() {}, // the typing decides
  fly() { call(); air(""); },
  sort() {
    air("");
    const shown = phone ? PLACES.slice(0, 3) : PLACES, top = under("sort") + 30, room = H - top - 24, gap = phone ? 10 : 20;
    const colW = Math.min(w, (W - (phone ? 32 : 112) - gap * (shown.length - 1)) / shown.length);
    const tall = (ids, s) => ids.reduce((t, id) => t + byId[id].el.offsetHeight * s + gap * .7, -gap * .7);
    const s = Math.min(colW / w, ...shown.map(([, ...ids]) => (room / tall(ids, 1)) * .98)), spots = {};
    labels.innerHTML = "";
    shown.forEach(([name, ...ids], k) => {
      const x = (k - (shown.length - 1) / 2) * (Math.max(w * s, phone ? 0 : 130) + gap);
      let y = top;
      for (const id of ids) { const h = byId[id].el.offsetHeight * s; spots[id] = { x, y: y + h / 2 - H / 2, s, r: 0, z: 0 }; y += h + gap * .7; }
      labels.insertAdjacentHTML("beforeend", `<span style="left:${W / 2 + x}px;top:${top - 32}px">${name}</span>`);
    });
    call(spots);
  },
  read() { call(); air(""); },
  join() {
    const tight = W < 960; // no room for the words between the cards: they go at the top right
    air("redwoods");
    const top = under("join"), mid = (top + H - 20) / 2, s = Math.min(phone ? .66 : tight ? .95 : 1.05, (H - top - 30) / (tight ? 560 : 430));
    const at = tight ? { redwoods: [-W * .22, top + 125 * s + 30], munnar: [W * .22, mid + 20], cost: [-W * .2, H - 95] } : { redwoods: [-W * .27, mid], munnar: [W * .27, mid - 110 * s], cost: [W * .25, mid + 130 * s] };
    call(Object.fromEntries(Object.entries(at).map(([id, [x, y]], k) => [id, { x, y: y - H / 2, s, r: [-3, 2, -1][k], z: 0 }])));
    const P = Object.values(at).map(([x, y]) => [W / 2 + x, y]), c = tight ? [W * .72, top + 70] : [W / 2, mid];
    lines.innerHTML = P.map(([x, y]) => `<path pathLength="1" d="M${x} ${y}Q${(x + c[0]) / 2} ${c[1]} ${c[0]} ${c[1]}"/>`).join("");
    labels.innerHTML = `<span style="left:${c[0]}px;top:${c[1] - (tight ? 34 : 44)}px;font-size:${phone ? 18 : 24}px">One weekend away</span>`;
  },
  say() { if (!asked) demo(); else ask(q.value); },
  end() { air("aurora"); call(); },
};

// ---------- a moment, typed ----------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function type(text, set, go) { for (let n = 1; n <= text.length && go(); n++) { set(text.slice(0, n)); await wait(38 + mix(n, 9) * 46); } }
function bring(m) { air(m.air); return m; }
const heroRoom = () => [under("hero") - scrollY, $(".foot").getBoundingClientRect().top - 22];
(async function moments() {
  const here = () => scene === "hero" && scrollY < H * .3;
  for (let k = 0; ; k = (k + 1) % 4) {
    while (!here()) await wait(200);
    const m = MOMENTS[k];
    if (still) $("#typed").textContent = m.say; else { await wait(500); await type(m.say, (t) => { $("#typed").textContent = t; }, here); await wait(240); }
    if (here()) { bring(m); call(three(m.get, ...heroRoom())); await wait(still ? 7000 : 4400); }
    if (!here()) continue;
    call(); air("");
    if (!still) await wait(700);
    $("#typed").textContent = "";
  }
})();

// ---------- say it yourself ----------
const q = $("#q");
let asked = false, showing = 0;
function ask(text) {
  if (scene !== "say") return;
  const words = text.toLowerCase().match(/[a-z']+/g) || [], score = (m) => words.filter((x) => m.words.split(" ").some((w) => x === w || (w.length > 3 && x.startsWith(w)))).length;
  if (!words.length) { call(); air(""); return; }
  const best = MOMENTS.map((m) => [score(m), m]).sort((a, b) => b[0] - a[0])[0], m = best[0] ? best[1] : MOMENTS[5];
  bring(m);
  call(three(m.get, under("say"), H - 28));
  $("#said").textContent = `Here: ${m.get.map((id) => SAVED[id][0]).join(", ")}`;
}
async function demo() { // it goes first, then it's your turn
  const mine = ++showing, go = () => scene === "say" && !asked && mine === showing, text = MOMENTS[5].say;
  call(); air(""); q.value = "";
  await wait(700);
  if (!still) await type(text, (t) => { q.value = t; }, go);
  if (go()) { q.value = text; await wait(250); if (go()) ask(text); }
}
const take = () => { asked = true; showing++; };
q.addEventListener("focus", () => { if (!asked) { take(); q.value = ""; } });
q.addEventListener("input", () => { take(); clearTimeout(ask.soon); ask.soon = setTimeout(() => ask(q.value), 350); });
$("#ask").addEventListener("submit", (e) => { e.preventDefault(); take(); ask(q.value); q.blur(); });
$("#chips").innerHTML = MOMENTS.filter((m) => m.chip).map((m) => `<button type="button">${m.chip}</button>`).join("");
$("#chips").addEventListener("click", async (e) => {
  if (e.target.tagName !== "BUTTON") return;
  take();
  const mine = showing, text = e.target.textContent;
  call();
  if (!still) await type(text, (t) => { q.value = t; }, () => mine === showing);
  if (mine === showing) { q.value = text; ask(text); }
});

// ---------- the one line ----------
const long = $("#long");
long.innerHTML = Array.from({ length: 17 }, (_, i) => i === 8 ? `<b>Look again just before you'd forget</b><small>An article you saved in January</small>` : `<i style="width:${(62 + mix(i, 4) * 38).toFixed(0)}%"></i>`).join("");
function shorten(p) {
  const on = scene === "read" ? 1 : 0, t = ease(clamp((p - .12) / .42));
  long.style.opacity = on; long.style.visibility = on ? "visible" : "hidden";
  if (!on) return;
  long.style.top = `${(under("read") + H) / 2}px`;
  const gap = clamp((H - under("read") - 170) / 16 - 9, 5, 15);
  for (const i of long.children) if (i.tagName === "I") { i.style.height = `${9 * (1 - t)}px`; i.style.marginBottom = i.style.marginTop = `${gap / 2 * (1 - t)}px`; i.style.opacity = 1 - t; }
  long.querySelector("b").style.transform = `scale(${lerp(.62, 1.12, t)})`;
  long.querySelector("b").style.opacity = lerp(.45, 1, t);
  long.querySelector("small").style.opacity = clamp(t * 3 - 2);
}

// ---------- every frame ----------
// Cards keep out from behind the words: an oval around them, [middle, width, height] of the screen
const HUSH = { hero: [.24, .36, .24], fly: [.5, .4, .26], sort: [.2, .4, .2], read: [.5, .46, .55], join: [.24, .4, .24], say: [.3, .44, .32], end: [.5, .42, .48] };
const parts = [...document.querySelectorAll("[data-scene]")], fly = [...document.querySelectorAll(".fly p")], GAP = 230, FAR = 2500;
let cam = 0, dim = 1, hold = 0, last = 0, tops = [];
function measure() {
  W = innerWidth; H = innerHeight; phone = W < 700;
  w = phone ? Math.min(178, W * .44) : clamp(W * .185, 210, 300);
  world.style.setProperty("--w", `${w}px`);
  lines.setAttribute("viewBox", `0 0 ${W} ${H}`);
  tops = parts.map((s) => s.offsetTop);
}
function frame(t) {
  const dt = Math.min(60, t - last), sy = scrollY;
  last = now = t;
  const k = Math.max(0, tops.findLastIndex((y) => y - sy <= H * .5)), name = parts[k].dataset.scene;
  if (name !== scene) { scene = name; marks(false); scenes[name](); requestAnimationFrame(() => marks(name === "sort" || name === "join")); }
  const p = clamp((sy - tops[k]) / Math.max(1, parts[k].offsetHeight - H)), flown = clamp((sy - tops[1] + H * .5) / (parts[1].offsetHeight + H * .1));
  if (scene === "hero" && sy > H * .3 && cards.some((c) => c.want)) { call(); air(""); }

  // Scrolling takes you back through it. The rest of the time it only drifts
  const aim = flown * 6400 + sy * .12 + (still ? 0 : t * .028), length = cards.length * GAP;
  cam += (aim - cam) * (still ? 1 : 1 - Math.exp(-dt / 110));
  const front = cards.some((c) => c.want), calm = scene === "fly" ? .85 : scene === "sort" || scene === "read" || front ? 0 : .4;
  dim += (calm - dim) * (1 - Math.exp(-dt / 320));
  hold += ((front ? 1 : 0) - hold) * (1 - Math.exp(-dt / 320)); // nothing passes in front of what came to you
  const [hy, hw, hh] = HUSH[scene], wide = phone ? 1.5 : 1;
  for (const c of cards) {
    const near = ((cam - c.z * GAP) % length + length) % length - length + 400, fog = clamp(1 + near / FAR) ** 1.4 * clamp((400 - near) / 360) * lerp(1, clamp((-40 - near) / 260), hold) * dim;
    const go = c.want && t >= c.due ? 1 : 0;
    c.f += (go - c.f) * (1 - Math.exp(-dt / (go ? 300 : 210)));
    if (c.f < .002 && !go) c.f = 0;
    if (c.want) for (const a in c.want) c.at[a] += (c.want[a] - c.at[a]) * (1 - Math.exp(-dt / 180));
    const sx = c.x * Math.max(W * .56, 380) * 900 / (900 - near) / (W * hw * wide), sz = (c.y * H * .62 * 900 / (900 - near) - (hy - .5) * H) / (H * hh);
    const low = scene === "hero" && Math.abs(sx) < 1 && sz * H * hh + (hy - .5) * H > H * .28 ? .12 : 1; // and from behind the form
    const f = c.f, o = lerp(fog * low * lerp(.1, 1, clamp((Math.hypot(sx, sz) - .75) * 2)), 1, f);
    c.el.style.visibility = o > .012 ? "visible" : "hidden";
    if (o <= .012) continue;
    const a = c.at || { x: 0, y: 0, z: 0, s: 1, r: 0 }, up = scene === "hero" ? sy : 0, sway = still ? 0 : Math.sin(t / 1900 + c.z) * lerp(7, 3, f);
    c.el.style.opacity = o.toFixed(3);
    c.el.style.transform = `translate(-50%,-50%) translate3d(${lerp(c.x * Math.max(W * .56, 380), a.x, f).toFixed(1)}px,${(lerp(c.y * H * .62, a.y - up, f) + sway).toFixed(1)}px,${lerp(near, a.z, f).toFixed(1)}px) rotate(${lerp(c.r, a.r, f).toFixed(2)}deg) scale(${lerp(1, a.s, f).toFixed(3)})`;
  }
  // The words come out of the same dark, and go past you
  const n = fly.length, at = clamp((sy - tops[1] + H * .32) / (parts[1].offsetHeight - H * .25)) * n;
  fly.forEach((el, i) => {
    const q = at - i, o = clamp(q * 5) * clamp((1 - q) * 5) * (at > 0 && at < n ? 1 : 0);
    el.style.visibility = o ? "visible" : "hidden";
    el.style.opacity = o.toFixed(3);
    el.style.transform = `translate(-50%,-50%) scale(${still ? 1 : (.72 + q * .46 + Math.max(0, q - .8) * 2).toFixed(3)})`;
  });
  shorten(p);
  requestAnimationFrame(frame);
}
addEventListener("resize", () => { const was = W; measure(); if (W !== was && scene && scene !== "hero") scenes[scene](); });
// The waitlist
for (const form of document.querySelectorAll("form.join")) {
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const note = form.nextElementSibling, button = form.querySelector("button"), was = button.textContent;
    button.disabled = true;
    button.textContent = "Joining…";
    note.classList.remove("bad");
    try {
      const r = await fetch("/api/waitlist", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      const said = await r.json();
      if (!r.ok) throw new Error(said.error);
      for (const f of document.querySelectorAll("form.join")) { f.hidden = true; f.nextElementSibling.textContent = said.said; f.nextElementSibling.classList.add("done"); }
    } catch (err) {
      note.textContent = err instanceof TypeError || err instanceof SyntaxError ? "That didn't go through. Check your connection and try again" : err.message;
      note.classList.add("bad");
    }
    button.disabled = false;
    button.textContent = was;
  });
}
measure();
document.fonts?.ready.then(measure);
requestAnimationFrame(frame);
