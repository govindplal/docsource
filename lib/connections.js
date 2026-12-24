// Connections between two things you saved. The sync weighs every pair by how close they are in meaning
// (pipeline/weights.py) and keeps each save's in D1, strongest first, weaker ones too. Yours are kept in
// R2, data/connections.json: { pairs: { "idA|idB": { kept, no, n, at, by } } }
//   kept  you (or an agent) connected them          no  you disconnected them, so it isn't made again
// The rest make themselves: all that are very close (CLOSE and up)
//   n     how often you followed it: a connection you use counts for more

import { readJSON, writeJSON } from "./actions.js";

const CLOSE = 0.78; // the same as in site/app.js, which says why

export const FILE = "data/connections.json";
export const pairOf = (a, b) => [a, b].sort().join("|");
const read = (env) => readJSON(env.MEDIA, FILE, { pairs: {} });

// Everything it's connected to, with its weight (0 to 1)
export async function near(env, id) {
  const row = await env.DB?.prepare("SELECT others FROM near WHERE id = ?1").bind(id).first().catch(() => null);
  if (row) return JSON.parse(row.others).map(([other, score]) => ({ id: other, score }));
  if (!env.VECTORS) return []; // new since the last sync: ask the search index
  // "#p" is the vector of what it's about; a long document's parts (c0, c1…) count for it with their best one
  const found = await env.VECTORS.queryById(`${id}#p`, { topK: 100, namespace: "about", returnValues: false, returnMetadata: "none" })
    .catch(() => null); // not indexed yet
  const best = new Map();
  for (const m of found?.matches || []) {
    const other = m.id.slice(0, m.id.lastIndexOf("#"));
    if (other !== id && !best.has(other)) best.set(other, +m.score.toFixed(3));
  }
  return [...best].map(([other, score]) => ({ id: other, score }));
}

// how: "keep", "no" (take it off, and don't make it again), "clear" (forget what you said) or "open" (you followed it)
export async function connect(env, a, b, how, by = "you") {
  if (a === b) throw new Error("Those are the same thing");
  const all = await read(env);
  all.pairs ||= {};
  const key = pairOf(a, b), was = all.pairs[key] || {};
  const now = { ...was, at: Date.now() };
  if (how === "open") now.n = (was.n || 0) + 1;
  else {
    delete now.kept; delete now.no; delete now.by;
    if (how === "keep") Object.assign(now, { kept: true, by });
    else if (how === "no") now.no = true;
    else if (how !== "clear") throw new Error("Say keep, no, clear or open");
  }
  if (now.kept || now.no || now.n) all.pairs[key] = now; else delete all.pairs[key];
  await writeJSON(env.MEDIA, FILE, all);
  return all;
}

// For agents: what's connected to one thing, yours first, then by weight. The weaker ones aren't shown on the site
export async function connectedTo(env, id, limit) {
  const [all, close] = await Promise.all([read(env), near(env, id)]);
  const said = new Map(Object.entries(all.pairs || {}).filter(([k]) => k.split("|").includes(id)).map(([k, v]) => [k.split("|").find((x) => x !== id), v]));
  const kept = [...said].filter(([, v]) => v.kept).map(([other]) => ({ id: other, connected: true, weight: 1 }));
  const rest = close.filter((c) => !said.get(c.id)?.kept && !said.get(c.id)?.no).map((c) => ({ id: c.id, connected: c.score >= CLOSE, weight: c.score }));
  return [...kept, ...rest].slice(0, limit * 2); // more than asked for: hidden and binned ones drop out later
}
