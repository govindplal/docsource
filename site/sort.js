// "Sort on this computer": Gemini Nano (built into Chrome) and Whisper (in a worker) look at
// every post still waiting for AI and send the result to /api/ai. The next sync merges the
// results into the library.

const $ = (s) => document.querySelector(s);

const MAX_IMAGES = 3;           // pictures or video frames per post
const MAX_SIDE = 768;           // pixels, longest side of each picture sent to the model
const MAX_AUDIO_SECONDS = 900;  // longer videos are judged from their frames alone
const AHEAD = 2;                // posts prepared while the model works on the current one
const PROMPT_VERSION = "browser-2";

const KINDS = ["tutorial", "tools", "tips", "news", "opinion", "recipe", "travel", "place", "art",
  "design", "product", "humor", "music", "fitness", "quote", "code", "career", "finance", "science", "other"];

const SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    summary: { type: "string" },
    display: { type: "string", enum: ["media", "content"] },
    reason: { type: "string" },
    content: { type: "string" },
    on_screen_text: { type: "string" },
    links: { type: "array", items: { type: "string" }, maxItems: 15 },
    tags: { type: "array", items: { type: "string" }, maxItems: 6 },
    kind: { type: "string", enum: KINDS },
  },
  required: ["title", "summary", "display", "reason", "content", "on_screen_text", "links", "tags", "kind"],
  additionalProperties: false,
};

const SYSTEM = `You sort posts someone saved on X and Instagram into their personal library.
You get the post's caption, what's said in it if it's a video, and a few pictures or video frames.

The key question: would this person lose anything by reading a text version instead of seeing the post?
Choose display "content" (keep as text) when the value is the information:
- someone talking to camera with tips, advice or an explanation
- a recommendation or list: tools, apps, websites, AI models, books, films, courses, places to visit
- steps, a recipe, a how-to, code, a prompt
- a screenshot, slide or infographic that is mostly words
- news, an announcement, a quote, a thread of thoughts
Choose display "media" (keep the picture or video) only when seeing it matters:
- scenery, travel, food shots, art, design or UI inspiration, fashion, how a product looks
- a demo or motion you have to watch, humour, music, dance, a performance, animals, a story told on camera
When unsure, prefer "content" if the caption or speech carries useful information.

Fields:
title: what the post is, specific and plain, under 70 characters, no full stop at the end
summary: one sentence
display: "content" or "media", from the question above
reason: a few words on why, in plain language
content: for "content", the useful information as Markdown: list every tool, step, name, number and link, under 200 words, no filler. For "media", one sentence on what's shown
on_screen_text: the main words visible in the pictures, under 80 words; empty if none
links: URLs, @handles, websites, apps, tools, books and places named
tags: 2 to 6 short lowercase topic tags
kind: the one word that fits best
Write in English.`;

const NANO_OPTIONS = {
  expectedInputs: [{ type: "text", languages: ["en"] }, { type: "image" }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
};

const state = {
  todo: [], next: 0, done: 0, failed: 0, times: [], running: false, paused: false, resume: null,
  base: null, speechReady: false, speechLabel: "",
};

// ---------- small helpers ----------
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function problem(text) {
  const el = $("#problem");
  el.textContent = text;
  el.hidden = !text;
}

async function getJSON(url) {
  const r = await fetch(url, { cache: "no-store" });
  if (r.status === 401) { location.href = "/sort"; throw new Error("signed out"); }
  if (!r.ok) throw new Error(`${url} answered ${r.status}`);
  return r.json();
}

async function fetchOk(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url.split("/").slice(-2).join("/")} answered ${r.status}`);
  return r;
}

const LOCAL_KEY = "ds-sorted-here";
function sortedHere() {
  try { return new Set(JSON.parse(localStorage.getItem(LOCAL_KEY) || "[]")); } catch { return new Set(); }
}
function rememberSorted(id) {
  try {
    const ids = [...sortedHere(), id].slice(-20000);
    localStorage.setItem(LOCAL_KEY, JSON.stringify(ids));
  } catch { /* storage is a convenience only */ }
}

function allMedia(it) {
  return [...(it.media || []), ...(it.quote?.media || [])].filter((m) => m.key);
}

const mediaUrl = (key) => `/media/${key.replace(/^media\//, "")}`;

function thumbOf(it) {
  const m = allMedia(it)[0];
  return m ? mediaUrl(m.thumb || m.poster || m.key) : "";
}

// ---------- pictures, frames and sound ----------
function once(el, event, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { done(); reject(new Error(`video ${event} timed out`)); }, ms);
    const ok = () => { done(); resolve(); };
    const bad = () => { done(); reject(new Error("video wouldn't load")); };
    function done() {
      clearTimeout(timer);
      el.removeEventListener(event, ok);
      el.removeEventListener("error", bad);
    }
    el.addEventListener(event, ok);
    el.addEventListener("error", bad);
  });
}

function toBitmap(source, w, h) {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h, 1));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const canvas = new OffscreenCanvas(cw, ch);
  canvas.getContext("2d").drawImage(source, 0, 0, cw, ch);
  return canvas.transferToImageBitmap();
}

async function loadImage(key) {
  const blob = await (await fetchOk(mediaUrl(key))).blob();
  const bmp = await createImageBitmap(blob);
  if (Math.max(bmp.width, bmp.height) <= MAX_SIDE) return bmp;
  const small = toBitmap(bmp, bmp.width, bmp.height);
  bmp.close();
  return small;
}

async function grabFrames(src, count, knownDuration) {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  v.src = src;
  try {
    await once(v, "loadeddata", 20000);
    const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : knownDuration || 0;
    const n = d < 2 ? 1 : count;
    const frames = [];
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? Math.min(d / 2, 0.5) : (d * (i + 0.5)) / n;
      if (Math.abs(v.currentTime - t) > 0.05) {
        v.currentTime = t;
        await once(v, "seeked", 10000);
      }
      frames.push(toBitmap(v, v.videoWidth, v.videoHeight));
    }
    return frames;
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}

// 16 kHz mono, or null when the video has no sound worth listening to
async function decodeAudio(buffer) {
  let decoded;
  try {
    decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(buffer);
  } catch {
    return null; // no audio track
  }
  const n = decoded.length;
  if (!n) return null;
  const out = decoded.getChannelData(0).slice();
  for (let c = 1; c < decoded.numberOfChannels; c++) {
    const ch = decoded.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += ch[i];
  }
  if (decoded.numberOfChannels > 1) for (let i = 0; i < n; i++) out[i] /= decoded.numberOfChannels;
  let sum = 0, count = 0;
  for (let i = 0; i < n; i += 16) { sum += out[i] * out[i]; count++; }
  return Math.sqrt(sum / count) < 0.003 ? null : out;
}

// ---------- speech worker ----------
const speech = { worker: null, next: 1, waiting: new Map() };

function speechCall(msg, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = speech.next++;
    speech.waiting.set(id, { resolve, reject });
    speech.worker.postMessage({ ...msg, id }, transfer);
  });
}

async function hasWebGPU() {
  if (new URLSearchParams(location.search).get("device") === "cpu") return false;
  try { return !!(await navigator.gpu?.requestAdapter()); } catch { return false; }
}

function speechPlan(gpu) {
  const pick = new URLSearchParams(location.search).get("speech");
  if (gpu) return { model: pick || "small", device: "webgpu", size: pick === "base" ? "about 145 MB" : "about 590 MB" };
  return { model: pick || "base", device: "wasm", size: pick === "small" ? "about 250 MB" : "about 80 MB" };
}

async function loadSpeech() {
  const plan = speechPlan(await hasWebGPU());
  speech.worker = new Worker("/sort-speech.js", { type: "module" });
  speech.worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === "progress") {
      $("#c-speech").textContent = `Downloading ${Math.round((100 * m.loaded) / m.total)}%`;
      return;
    }
    const w = speech.waiting.get(m.id);
    if (!w) return;
    speech.waiting.delete(m.id);
    if (m.type === "error") w.reject(new Error(m.error));
    else w.resolve(m);
  };
  speech.worker.onerror = (e) => problem(`The speech model stopped: ${e.message || "unknown error"}`);
  $("#c-speech").textContent = "Downloading…";
  const { label } = await speechCall({ type: "load", model: plan.model, device: plan.device });
  state.speechReady = true;
  state.speechLabel = label;
  $("#c-speech").textContent = `Ready, ${label}`;
}

// ---------- Gemini Nano ----------
async function nanoCreate(onProgress) {
  state.base?.destroy?.();
  state.base = await LanguageModel.create({
    ...NANO_OPTIONS,
    initialPrompts: [{ role: "system", content: SYSTEM }],
    monitor(m) { m.addEventListener("downloadprogress", (e) => onProgress?.(e.loaded)); },
  });
}

async function nanoAsk(text, images) {
  const session = await state.base.clone();
  try {
    const content = [{ type: "text", value: text }, ...images.map((value) => ({ type: "image", value }))];
    const raw = await session.prompt([{ role: "user", content }], { responseConstraint: SCHEMA });
    return JSON.parse(raw);
  } finally {
    session.destroy();
  }
}

async function nanoSort(text, images) {
  try {
    return await nanoAsk(text, images);
  } catch (e) {
    if (e?.name === "QuotaExceededError" || e?.name === "SyntaxError") {
      // Too much to fit, or a garbled answer: try again with less
      return nanoAsk(text.slice(0, 5000), images.slice(0, 2));
    }
    if (e?.name === "NotSupportedError") throw e;
    // The model may have restarted under us: open a fresh session and try once more
    await nanoCreate();
    return nanoAsk(text, images);
  }
}

// ---------- one post ----------
async function prepare(it) {
  const media = allMedia(it);
  const videos = media.filter((m) => m.type === "video");
  const framesEach = videos.length === 1 && media.length === 1 ? MAX_IMAGES : 2;
  const images = [];
  const listening = [];
  for (const m of media) {
    if (m.type === "video") {
      const dur = m.duration || 0;
      let src = mediaUrl(m.key);
      let objectUrl = null;
      let audio = null;
      // Fetch short videos once for both sound and frames; longer ones stream for frames only
      if (listening.length < 2 && dur > 1 && dur <= MAX_AUDIO_SECONDS) {
        const blob = await (await fetchOk(src)).blob();
        objectUrl = URL.createObjectURL(blob);
        src = objectUrl;
        audio = await decodeAudio(await blob.arrayBuffer());
      }
      try {
        if (images.length < MAX_IMAGES) {
          const frames = await grabFrames(src, Math.min(framesEach, MAX_IMAGES - images.length), dur).catch(() => null);
          if (frames?.length) images.push(...frames);
          else if (m.poster) images.push(await loadImage(m.poster).catch(() => null));
        }
      } finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      }
      if (audio) listening.push(speechCall({ type: "transcribe", audio }, [audio.buffer]));
    } else if (images.length < MAX_IMAGES) {
      images.push(await loadImage(m.key).catch(() => null));
    }
  }
  const heard = (await Promise.all(listening)).filter((t) => t.said);
  if (!images.some(Boolean) && !heard.length) throw new Error("couldn't load this post's pictures or video");
  return {
    images: images.filter(Boolean),
    hasVideo: videos.length > 0,
    framesOnly: videos.length > 0 && videos.length === media.length,
    said: heard.map((t) => t.said).join("\n\n"),
    english: heard.map((t) => t.english).join("\n\n"),
  };
}

function postText(it, prep) {
  const platform = it.platform === "x" ? "X" : "Instagram";
  const who = it.author?.handle ? `@${it.author.handle}` : "someone";
  let t = `Post by ${who} on ${platform}\n\nCaption:\n"""\n${(it.text || "(no caption)").slice(0, 3000)}\n"""`;
  if (it.quote) t += `\n\nIt quotes @${it.quote.author?.handle || "someone"}:\n"""\n${(it.quote.text || "").slice(0, 1500)}\n"""`;
  if (it.article) t += `\n\nLinked article: ${it.article.title || ""}\n${(it.article.text || "").slice(0, 2000)}`;
  if (prep.english) {
    const note = prep.english !== prep.said ? " (translated to English)" : "";
    t += `\n\nWhat's said in the video${note}:\n"""\n${prep.english.slice(0, 6000)}\n"""`;
  } else if (prep.hasVideo) {
    t += "\n\nNobody speaks in the video";
  }
  const n = prep.images.length;
  if (n) t += `\n\n${plural(n, prep.framesOnly ? "frame" : "picture")} attached${prep.framesOnly ? ", in order" : ""}`;
  return t;
}

const asText = (v) => (typeof v === "string" ? v.trim() : "");
const asList = (v) => (Array.isArray(v) ? v.map(asText).filter(Boolean) : []);

function clean(ai, prep) {
  return {
    display: ai.display === "content" ? "content" : "media",
    reason: asText(ai.reason),
    title: asText(ai.title).replace(/\.$/, "").slice(0, 120),
    summary: asText(ai.summary),
    content: asText(ai.content),
    transcript: prep.said,
    on_screen_text: asText(ai.on_screen_text),
    links: [...new Set(asList(ai.links))].slice(0, 20),
    tags: [...new Set(asList(ai.tags).map((t) => t.toLowerCase()))].slice(0, 6),
    kind: KINDS.includes(ai.kind) ? ai.kind : "other",
    model: `gemini-nano in Chrome${prep.said ? ` + ${state.speechLabel.split(" on ")[0]}` : ""}`,
    sorted_on: "browser",
    prompt: PROMPT_VERSION,
  };
}

async function saveResult(id, ai) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch("/api/ai", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, ai }),
    }).catch(() => null);
    if (r?.ok) return;
    if (r?.status === 401) {
      const e = new Error("You've been signed out. Reload the page and sign in to carry on");
      e.fatal = true;
      throw e;
    }
    if (attempt >= 3) throw new Error(`couldn't save the result (${r ? r.status : "offline"})`);
    await sleep(2000 * (attempt + 1));
  }
}

// ---------- progress ----------
function paceText() {
  const left = state.todo.length - state.done - state.failed;
  if (state.times.length < 3) return `${plural(left, "post")} to go`;
  const recent = state.times.slice(-20);
  const perPost = (recent[recent.length - 1] - recent[0]) / (recent.length - 1);
  const perHour = Math.round(3600000 / perPost);
  const hours = (left * perPost) / 3600000;
  if (!left) return `${perHour.toLocaleString()} an hour`;
  const eta = hours < 1 ? plural(Math.max(1, Math.round(hours * 60)), "minute") : `${hours.toFixed(hours < 10 ? 1 : 0)} hours`;
  return `${perHour.toLocaleString()} an hour, ${plural(left, "post")} to go, about ${eta} at this pace`;
}

function showNow(it, step) {
  const el = $("#now");
  el.replaceChildren();
  if (!it) { el.textContent = step || ""; return; }
  const src = thumbOf(it);
  if (src) {
    const img = new Image();
    img.src = src;
    img.alt = "";
    el.append(img);
  }
  const p = document.createElement("p");
  const b = document.createElement("strong");
  b.textContent = step;
  p.append(b, ` ${it.author?.handle ? `@${it.author.handle}` : ""} on ${it.platform === "x" ? "X" : "Instagram"}`);
  el.append(p);
}

function addResult(it, ai, error) {
  const li = document.createElement("li");
  li.className = error ? "failed" : ai.display === "content" ? "text" : "media";
  const src = thumbOf(it);
  if (src) {
    const img = new Image();
    img.src = src;
    img.alt = "";
    img.loading = "lazy";
    li.append(img);
  }
  li.title = error ? `Skipped: ${error}` : ai.title;
  $("#strip").prepend(li);
  while ($("#strip").children.length > 600) $("#strip").lastElementChild.remove();

  const row = document.createElement("li");
  row.className = li.className;
  const h = document.createElement("p");
  h.className = "t";
  h.textContent = error ? `Skipped @${it.author?.handle || it.id}` : ai.title || "(no title)";
  const d = document.createElement("p");
  d.className = "d";
  if (error) d.textContent = error;
  else {
    const verdict = document.createElement("span");
    verdict.className = "verdict";
    verdict.textContent = ai.display === "content" ? "Kept as text" : "Kept as media";
    d.append(verdict, ai.reason ? `: ${ai.reason}` : "");
  }
  if (src) row.append(li.firstChild.cloneNode());
  const words = document.createElement("div");
  words.append(h, d);
  row.append(words);
  $("#log").prepend(row);
  while ($("#log").children.length > 8) $("#log").lastElementChild.remove();
}

function renderTally() {
  $("#done").textContent = state.done.toLocaleString();
  $("#done-label").textContent = `sorted${state.failed ? `, ${state.failed} skipped` : ""}`;
  $("#pace").textContent = paceText();
}

function setButton() {
  const btn = $("#start");
  btn.disabled = false;
  btn.textContent = !state.running ? "Start sorting" : state.paused ? "Resume" : "Pause";
}

// Keep the screen on while sorting, so the laptop doesn't sleep halfway
let lock = null;
async function keepAwake() {
  try { lock = await navigator.wakeLock?.request("screen"); } catch { lock = null; }
}
document.addEventListener("visibilitychange", () => {
  if (!state.running) return;
  if (document.visibilityState === "visible") {
    keepAwake();
    $("#hint").textContent = "Keep this tab open and in view while it works. Results join the library at the next sync, within about an hour";
  } else {
    $("#hint").textContent = "This tab is in the background, so video frames may stall. Bring it back into view to keep the pace up";
  }
});

// ---------- the run ----------
async function run() {
  state.running = true;
  state.paused = false;
  setButton();
  $("#run").hidden = false;
  keepAwake();
  renderTally();

  const ahead = [];
  const fill = () => {
    while (!state.paused && ahead.length < AHEAD && state.next < state.todo.length) {
      const it = state.todo[state.next++];
      ahead.push({ it, ready: prepare(it).catch((error) => ({ error })) });
    }
  };

  while (true) {
    if (!ahead.length) {
      if (state.next >= state.todo.length) break;
      if (state.paused) {
        showNow(null, "Paused");
        await new Promise((r) => { state.resume = r; });
      }
      fill();
      continue;
    }
    const { it, ready } = ahead.shift();
    showNow(it, "Listening and looking");
    const prep = await ready;
    fill();
    try {
      if (prep.error) throw prep.error;
      showNow(it, "Deciding");
      const ai = clean(await nanoSort(postText(it, prep), prep.images), prep);
      await saveResult(it.id, ai);
      rememberSorted(it.id);
      state.done++;
      state.times.push(performance.now());
      addResult(it, ai);
    } catch (e) {
      state.failed++;
      addResult(it, null, String(e?.message || e).slice(0, 160));
      if (e?.fatal) {
        problem(e.message);
        break;
      }
    } finally {
      for (const b of prep.images || []) b?.close?.();
    }
    renderTally();
  }

  state.running = false;
  lock?.release?.().catch(() => {});
  setButton();
  const left = state.todo.length - state.done - state.failed;
  showNow(null, left ? "" : `All done here: ${plural(state.done, "post")} sorted. They join the library at the next sync`);
  if (!left) {
    $("#start").disabled = true;
    $("#start").textContent = "All sorted";
  }
}

$("#start").addEventListener("click", async () => {
  if (state.running) {
    state.paused = !state.paused;
    if (!state.paused) state.resume?.();
    setButton();
    return;
  }
  const btn = $("#start");
  btn.disabled = true;
  problem("");
  try {
    if (!state.base) {
      // create() has to come straight after the click: Chrome only downloads Gemini Nano for a user action
      $("#c-nano").textContent = "Downloading…";
      await nanoCreate((p) => { $("#c-nano").textContent = `Downloading ${Math.round(p * 100)}%`; });
      $("#c-nano").textContent = "Ready";
    }
    if (!state.speechReady) await loadSpeech();
  } catch (e) {
    problem(`Couldn't get the models ready: ${e?.message || e}`);
    setButton();
    return;
  }
  run();
});

// ---------- first look ----------
async function init() {
  let gpu = false;
  try {
    const [index, ai] = await Promise.all([getJSON("/api/items"), getJSON("/api/ai")]);
    const skip = new Set([...(ai.pending || []), ...sortedHere()]);
    state.todo = (index.items || []).filter(
      (it) => it.status === "ok" && it.needs_ai && allMedia(it).length && !skip.has(it.id),
    );
    const vids = state.todo.filter((it) => allMedia(it).some((m) => m.type === "video")).length;
    $("#c-posts").textContent = state.todo.length
      ? `${plural(state.todo.length, "post")}, ${vids.toLocaleString()} of them videos`
      : "None, everything has been looked at";
  } catch (e) {
    $("#c-posts").textContent = `Couldn't load the library (${e.message})`;
    return;
  }

  gpu = await hasWebGPU();
  const plan = speechPlan(gpu);
  $("#c-speech").textContent = `Whisper ${plan.model} on the ${gpu ? "GPU" : "CPU"}, downloads when you start (${plan.size})`;

  if (!("LanguageModel" in self)) {
    $("#c-nano").textContent = "Not in this browser";
    problem("Gemini Nano needs Chrome 148 or newer on a Windows, Mac or Linux computer. Open this page there to sort");
    return;
  }
  let availability;
  try { availability = await LanguageModel.availability(NANO_OPTIONS); } catch (e) { availability = `error: ${e.message}`; }
  const words = {
    available: "Ready",
    downloadable: "Downloads when you start, a few GB, once",
    downloading: "Downloading in Chrome",
    unavailable: "This computer can't run it",
  };
  $("#c-nano").textContent = words[availability] || availability;
  if (availability === "unavailable") {
    problem("Chrome says Gemini Nano can't run here. It needs 22 GB of free disk and either a GPU with more than 4 GB of memory or 16 GB of RAM");
    return;
  }
  if (state.todo.length) $("#start").disabled = false;
}

init();
