// Notifications on a phone or laptop: what fits this week's work, on Monday morning, and for the owner when the sync has
// stopped. Nothing private goes through the browser maker's servers: the push is empty, and site/sw.js asks the site
// what to say. Everything is in R2, config/push.json:
//   { key: { publicKey, privateKey }, devices: [{ endpoint, zone, week: the Monday it last rang for }],
//     told: when it last said the sync had stopped, say: "week" or "stopped" }

import { readJSON, writeJSON } from "./actions.js";
import { working } from "./doing.js";

const FILE = "config/push.json";
const STOPPED = 6 * 3600e3, MORNING = 8;
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" };
// The browser makers' own push servers, and no others: the site sends requests to whatever address is here
const SERVERS = /^https:\/\/(fcm\.googleapis\.com|[\w-]+\.push\.apple\.com|updates\.push\.services\.mozilla\.com|[\w.-]+\.notify\.windows\.com)\//;
const read = (env) => readJSON(env.MEDIA, FILE, { devices: [] });
const url64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// The site's public key for this library, made the first time it's asked for
export async function keyFor(env) {
  const all = await read(env);
  if (!all.key) {
    const pair = await crypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
    all.key = { publicKey: url64(await crypto.subtle.exportKey("raw", pair.publicKey)), privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey) };
    await writeJSON(env.MEDIA, FILE, all);
  }
  return all.key.publicKey;
}

const zoned = (zone, now) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  return { monday: p.weekday === "Mon" && Number(p.hour) >= MORNING, date: `${p.year}-${p.month}-${p.day}` };
};

export async function subscribe(env, { endpoint } = {}, zone) {
  if (!SERVERS.test(endpoint)) throw new Error("This browser's notifications can't be used");
  try { zoned(zone, Date.now()); } catch { zone = "UTC"; }
  const all = await read(env);
  all.devices = [...all.devices.filter((d) => d.endpoint !== endpoint), { endpoint, zone }].slice(-10);
  await writeJSON(env.MEDIA, FILE, all);
}
export async function quiet(env, endpoint) {
  const all = await read(env);
  await writeJSON(env.MEDIA, FILE, { ...all, devices: all.devices.filter((d) => d.endpoint !== endpoint) });
}

async function send(env, { key, devices }) {
  const sign = await crypto.subtle.importKey("jwk", key.privateKey, ALGORITHM, false, ["sign"]);
  const part = (o) => url64(new TextEncoder().encode(JSON.stringify(o)));
  const gone = [];
  await Promise.all(devices.map(async ({ endpoint }) => {
    const claim = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "https://github.com/govindplal/docsource" })}`;
    const signature = url64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, sign, new TextEncoder().encode(claim)));
    const r = await fetch(endpoint, { method: "POST", headers: { authorization: `vapid t=${claim}.${signature}, k=${key.publicKey}`, ttl: "43200", urgency: "normal" } }).catch(() => null);
    if (r && [404, 410].includes(r.status)) gone.push(endpoint); // turned off there
  }));
  return gone;
}

// The clock asks this each time it ticks (functions/api/search-sync.js)
export async function ring(env, now = Date.now()) {
  const all = await read(env);
  if (!all.devices.length || !all.key) return null;
  const due = all.devices.filter((d) => { const z = zoned(d.zone, now); return z.monday && z.date !== d.week; });
  let say = null, to = due;
  if (due.length) {
    const { doing } = await working(env, now);
    for (const d of due) d.week = zoned(d.zone, now).date;
    if (doing.some((d) => d.saves.length)) say = "week"; // nothing that fits, nothing to say
  }
  if (!say && !env.WHO) {
    const at = ((await readJSON(env.MEDIA, "data/state.json", {})).last_run?.finished_at || 0) * 1000;
    if (at && now - at > STOPPED && (all.told || 0) < at) { say = "stopped"; to = all.devices; all.told = now; }
  }
  if (!say && !due.length) return null;
  all.say = say || all.say;
  await writeJSON(env.MEDIA, FILE, all);
  const gone = say ? await send(env, { key: all.key, devices: to }) : [];
  for (const endpoint of gone) await quiet(env, endpoint);
  return say;
}

// What the notification says
export async function note(env) {
  const { say } = await read(env);
  if (say === "stopped") return { title: "docsource has stopped syncing", body: "Nothing new has come in for over 6 hours. GitHub's Actions tab says why", url: "/" };
  const { doing } = await working(env), saves = doing.flatMap((d) => d.saves);
  return saves.length ? { title: `While you're ${doing.find((d) => d.saves.length).what}`, body: saves.slice(0, 3).map((s) => s.why).join("\n"), url: "/" }
    : { title: "docsource", body: "Your library is here when you need it", url: "/" };
}
