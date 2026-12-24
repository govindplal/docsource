// Connections between two things you saved. Meaning comes from the search index (Vectorize); yours are kept in
// R2, data/connections.json: { pairs: { "idA|idB": { kept, no, n, at, by } } }
//   kept  you (or an agent) connected them          no  you disconnected them, so it isn't made again
// The rest make themselves: they're close in meaning, and nothing is stored for them
//   n     how often you followed it: a connection you use counts for more

import { readJSON, writeJSON } from "./actions.js";

const CLOSE = 0.78; // the same as in site/app.js, which says why

export const FILE = "data/connections.json";
export const pairOf = (a, b) => [a, b].sort().join("|");
const read = (env) => readJSON(env.MEDIA, FILE, { pairs: {} });

export async function near(env, id, limit = 40) {
  if (!env.VECTORS) return [];
  // "#p" is the vector of what it's about; a long document's parts (c0, c1…) count for it with their best one
  const found = await env.VECTORS.queryById(`${id}#p`, { topK: 100, namespace: "about", returnValues: false, returnMetadata: "none" })
    .catch(() => null); // not indexed yet
  const best = new Map();
  for (const m of found?.matches || []) {
    const other = m.id.slice(0, m.id.lastIndexOf("#"));
    if (other !== id && !best.has(other)) best.set(other, +m.score.toFixed(3));
  }
  return [...best].slice(0, limit).map(([other, score]) => ({ id: other, score }));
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

// For agents: what's connected to one thing, yours first, then close in meaning
export async function connectedTo(env, id, limit) {
  const [all, close] = await Promise.all([read(env), near(env, id)]);
  const said = new Map(Object.entries(all.pairs || {}).filter(([k]) => k.split("|").includes(id)).map(([k, v]) => [k.split("|").find((x) => x !== id), v]));
  const kept = [...said].filter(([, v]) => v.kept).map(([other]) => ({ id: other, kept: true }));
  const rest = close.filter((c) => c.score >= CLOSE && !said.get(c.id)?.kept && !said.get(c.id)?.no);
  return [...kept, ...rest].slice(0, limit * 2); // more than asked for: hidden and binned ones drop out later
}
