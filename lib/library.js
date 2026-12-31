// The library as agents see it (functions/mcp.js): read from D1, where the sync keeps a card for every
// post and document, because the whole library file is too big to read on each call.

import { readJSON } from "./actions.js";
import { connectedTo } from "./connections.js";
import { ID, SOURCES } from "./ids.js";
import { MEDIA_COUNTS, search } from "./search.js";

const PAGE = 20000; // characters of a document per call
const day = (s) => (s ? new Date(s * 1000).toISOString().slice(0, 10) : undefined);
const parse = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };
const trim = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length)));
const plain = (s) => String(s || "").replace(/[\u0001\u0002]/g, "").replace(/\s+/g, " ").trim();

const COLUMNS = "seq, id, platform, passages AS pieces, card, category, saved_at, visible";
export async function rowsOf(env, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 90) {
    const some = ids.slice(i, i + 90);
    const found = await env.DB.prepare(`SELECT ${COLUMNS} FROM posts WHERE id IN (${some.map((_, k) => `?${k + 1}`).join(",")})`).bind(...some).all();
    for (const r of found.results || []) out.set(r.id, { ...r, card: parse(r.card) });
  }
  return out;
}

// What an action needs to know about a post (lib/actions.js run)
export const asPost = (r) => ({ id: r.id, platform: r.platform, title: r.card.title, place: r.card.place, summary: r.card.summary,
  url: r.card.url, tags: r.card.tags || [], category: r.category, media: r.card.media || [] });

function tagsOf(row, tags) {
  const mine = tags[row.id] || {};
  const hidden = new Set(mine.hide || []);
  return [...new Set([...(mine.add || []), ...(row.card.tags || []).map((t) => String(t).toLowerCase()).filter((t) => !hidden.has(t))])];
}

function brief(origin, row, tags, bin, why) {
  const c = row.card;
  const said = (why || []).find((w) => w.s);
  return trim({
    id: row.id, title: c.title, source: SOURCES[row.platform], type: c.doc?.type, author: c.author, category: row.category,
    place: c.place, summary: c.summary, tags: tagsOf(row, tags), words: c.doc?.words, inside: c.doc?.inside, saved: day(row.saved_at),
    matched: said ? trim({ text: plain(said.s), in: { notes: "description", screen: "text on screen", said: "speech", doc: "text" }[said.k] || said.k, second: said.t }) : undefined,
    in_bin: bin[row.id] ? true : undefined, hidden: row.visible === 0 && !bin[row.id] ? true : undefined,
    original: c.url, link: `${origin}/#p/${encodeURIComponent(row.id)}`,
  });
}

const own = async (env) => {
  const [tags, bin] = await Promise.all([readJSON(env.MEDIA, "data/tags.json", {}), readJSON(env.MEDIA, "data/bin.json", { ids: {} })]);
  return { tags, bin: bin.ids || {} };
};

const platformsOf = (source) => ({ posts: ["x", "ig"], documents: ["nt", "gd", "up", "nb"], x: ["x"], instagram: ["ig"], notion: ["nt"],
  drive: ["gd"], uploads: ["up"], notes: ["nb"], web: ["wb"] }[source] || null);

export async function find(env, origin, { query, limit = 10, source, category, tag, include_hidden }) {
  const [found, { tags, bin }] = await Promise.all([search(env, query), own(env)]);
  const platforms = platformsOf(source);
  const hits = platforms ? found.results.filter((r) => platforms.includes(r.id.split(":")[0])) : found.results;
  const out = [];
  let more = false;
  for (let i = 0; i < hits.length && !more; i += 90) {
    const rows = await rowsOf(env, hits.slice(i, i + 90).map((h) => h.id));
    for (const h of hits.slice(i, i + 90)) {
      const row = rows.get(h.id);
      if (!row || (!include_hidden && (bin[h.id] || row.visible === 0))) continue;
      if (category && row.category.toLowerCase() !== category.toLowerCase()) continue;
      if (tag && !tagsOf(row, tags).includes(tag.toLowerCase())) continue;
      if (out.length >= limit) { more = true; break; }
      out.push(brief(origin, row, tags, bin, h.why));
    }
  }
  const trouble = found.words_error && found.meaning_error ? "Search isn't working right now" : undefined;
  if (trouble && !out.length) throw new Error(trouble);
  return { results: out, more };
}

const PLATFORM = "CASE platform " + Object.entries(SOURCES).map(([k, v]) => `WHEN '${k}' THEN '${v}'`).join(" ") + " ELSE platform END";
const SPLITS = {
  category: "CASE category WHEN '' THEN 'Not sorted yet' ELSE category END", source: PLATFORM,
  author: "json_extract(card, '$.author')", place: "json_extract(card, '$.place')",
  month_saved: "strftime('%Y-%m', saved_at, 'unixepoch')", month_posted: "strftime('%Y-%m', json_extract(card, '$.created'), 'unixepoch')",
};

// "kochi cafe OR cochin" as [[kochi, cafe], [cochin]]: alternatives of words that must all be there. A phrase stays together
const wordsOf = (s) => String(s || "").split(/\s+OR\s+/).map((part) => (part.match(/"[^"]+"|[\p{L}\p{N}\p{M}]+/gu) || [])
  .map((w) => w.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim()).filter(Boolean)).filter((g) => g.length).slice(0, 8);

// The saves that fit, as SQL. Exact, unlike search, which ranks and drops weak matches
async function fitting(env, { words, exactly, source, category, tag, after, before, include_hidden }) {
  const { tags, bin } = await own(env);
  const where = [], args = [];
  const bind = (v) => { args.push(v); return `?${args.length}`; };
  const among = (list) => `(SELECT value FROM json_each(${bind(JSON.stringify(list))}))`;
  if (!include_hidden) where.push("visible = 1", `id NOT IN ${among(Object.keys(bin))}`);
  const platforms = platformsOf(source);
  if (platforms) where.push(`platform IN ${among(platforms)}`);
  if (category) where.push(`category = ${bind(category)} COLLATE NOCASE`);
  for (const [name, date, is] of [["after", after, ">="], ["before", before, "<"]]) {
    if (!date) continue;
    const t = Date.parse(date);
    if (!Number.isFinite(t)) throw new Error(`\`${name}\` should be a date like 2026-12-01`);
    where.push(`saved_at ${is} ${bind(Math.floor(t / 1000))}`);
  }
  if (tag) {
    const name = tag.toLowerCase(), those = (k) => Object.entries(tags).filter(([, t]) => (t[k] || []).some((x) => x.toLowerCase() === name)).map(([id]) => id);
    where.push(`((id NOT IN ${among(those("hide"))} AND EXISTS (SELECT 1 FROM json_each(posts.card, '$.tags') WHERE lower(value) = ${bind(name)})) OR id IN ${among(those("add"))})`);
  }
  if (words) {
    const any = wordsOf(words);
    if (!any.length) throw new Error("Say which words");
    // The word itself has something else on both sides of it; other scripts than Latin go by the index alone
    const has = (w) => `seq IN (SELECT rowid / 1000 FROM passages WHERE passages MATCH ${bind(`"${w}"`)} AND ${MEDIA_COUNTS}${exactly && /^[a-z0-9 ]+$/.test(w)
      ? ` AND ' ' || lower(text) || ' ' GLOB ${bind(`*[^a-z0-9]${w}[^a-z0-9]*`)}` : ""})`;
    where.push(`(${any.map((g) => `(${g.map(has).join(" AND ")})`).join(" OR ")})`);
  }
  return { sql: where.length ? `WHERE ${where.join(" AND ")}` : "", args, tags, bin };
}

// X and Instagram don't say when something was saved, so what was there at the first sync has that day
async function datesNote(env) {
  const row = await env.DB.prepare("SELECT MIN(saved_at) AS at FROM posts WHERE platform IN ('x', 'ig') AND saved_at > 0").first();
  return row?.at ? `Nothing can be said about how their saving changed before ${day(row.at)}. That's when docsource first brought in all their older X and Instagram saves, so those carry that day or the few after it, and X and Instagram don't say when each was really saved. by month_posted says when the posts were made, which is something else` : undefined;
}

export async function recent(env, origin, { limit = 20, offset = 0, ...filters }) {
  const { sql, args, tags, bin } = await fitting(env, filters);
  const [rows, all] = await env.DB.batch([
    env.DB.prepare(`SELECT ${COLUMNS} FROM posts ${sql} ORDER BY saved_at DESC, seq DESC LIMIT ${limit} OFFSET ${offset}`).bind(...args),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM posts ${sql}`).bind(...args)]);
  const total = all.results[0].n;
  return { results: rows.results.map((r) => brief(origin, { ...r, card: parse(r.card) }, tags, bin)), total, more: total > offset + limit,
    dates: filters.after || filters.before ? await datesNote(env) : undefined };
}

// How many fit, and how they split up
export async function count(env, { by, ...filters }) {
  const { sql, args, tags, bin } = await fitting(env, filters);
  const number = async (f) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM posts ${f.sql}`).bind(...f.args).first()).n;
  const saves = await number({ sql, args });
  const out = { saves, exactly: filters.words ? await number(await fitting(env, { ...filters, exactly: true })) : undefined };
  if (by === "tag") {
    const n = new Map();
    for (const r of (await env.DB.prepare(`SELECT id, json_extract(card, '$.tags') AS t FROM posts ${sql}`).bind(...args).all()).results) {
      for (const t of tagsOf({ id: r.id, card: { tags: JSON.parse(r.t || "[]") } }, tags)) n.set(t, (n.get(t) || 0) + 1);
    }
    out.split = Object.fromEntries([...n].sort((a, b) => b[1] - a[1]).slice(0, 30));
  } else if (by) {
    const months = by.startsWith("month");
    const rows = (await env.DB.prepare(`SELECT ${SPLITS[by]} AS k, COUNT(*) AS n FROM posts ${sql} GROUP BY k HAVING k IS NOT NULL ORDER BY ${months ? "k DESC" : "n DESC"} LIMIT 30`).bind(...args).all()).results;
    out.split = Object.fromEntries((months ? rows.reverse() : rows).map((r) => [r.k, r.n]));
  }
  if (by === "month_saved" || filters.after || filters.before) out.dates = await datesNote(env);
  return trim(out);
}

// The ids of the ones that fit, for the site to show them
export async function idsOf(env, filters) {
  const { sql, args } = await fitting(env, filters);
  return (await env.DB.prepare(`SELECT id FROM posts ${sql} ORDER BY saved_at DESC, seq DESC`).bind(...args).all()).results.map((r) => r.id);
}

// What one thing is connected to: yours first, then by weight
export async function connected(env, origin, id, limit) {
  if (!ID.test(id)) throw new Error("That isn't an id. Use one from search or recent");
  const [found, { tags, bin }] = await Promise.all([connectedTo(env, id, limit), own(env)]);
  const rows = await rowsOf(env, found.map((f) => f.id));
  return { connections: found.filter((f) => rows.has(f.id) && !bin[f.id] && (f.weight === 1 || rows.get(f.id).visible !== 0)).slice(0, limit)
    .map((f) => ({ ...brief(origin, rows.get(f.id), tags, bin), connected: f.connected, weight: f.weight })) };
}

// Everything known about one post or document, a page of its text at a time
export async function open(env, origin, id, offset = 0) {
  if (!ID.test(id)) throw new Error("That isn't an id. Use one from search or recent");
  const row = (await rowsOf(env, [id])).get(id);
  if (!row) throw new Error(`Nothing in the library has the id ${id}`);
  const [{ tags, bin }, lists] = await Promise.all([own(env), readJSON(env.MEDIA, "data/lists.json", { lists: {} })]);
  const out = brief(origin, row, tags, bin);
  out.on_lists = Object.values(lists.lists || {}).filter((l) => l.entries.some((e) => e.from === id)).map((l) => l.name);
  out.created = day(row.card.created);
  let text = "";
  if (row.card.doc) {
    const obj = await env.MEDIA.get(row.card.doc.text);
    text = obj ? await obj.text() : "";
    out.path = row.card.doc.path;
  } else {
    // A post's words: its caption, what's on screen and what's said (with the second), as search has them
    const one = env.DB.prepare("SELECT kind, media, start, text FROM passages WHERE rowid = ?1");
    const n = Math.min(row.pieces || 0, 300);
    const got = [];
    for (let i = 0; i < n; i += 100) {
      const batch = await env.DB.batch(Array.from({ length: Math.min(100, n - i) }, (_, k) => one.bind(row.seq * 1000 + i + k)));
      got.push(...batch.map((b) => b.results[0]).filter(Boolean));
    }
    const names = { caption: "Caption", notes: "Notes", screen: "On screen", said: "Said" };
    let last = "";
    text = got.map((p) => {
      const at = p.start != null ? `[${Math.floor(p.start / 60)}:${String(Math.floor(p.start % 60)).padStart(2, "0")}] ` : "";
      const head = p.kind !== last ? `${last ? "\n" : ""}## ${names[p.kind] || p.kind}\n` : "";
      last = p.kind;
      return head + at + p.text;
    }).join("\n");
    out.media = (row.card.media || []).map((m, i) => trim({ n: i, type: m.type, seconds: m.duration && Math.round(m.duration) }));
  }
  const from = Math.max(0, Math.floor(offset));
  return { ...trim(out), text: text.slice(from, from + PAGE), ...(text.length > from + PAGE ? { next_offset: from + PAGE, text_length: text.length } : {}) };
}

export async function showLists(env, origin, name) {
  const all = Object.values((await readJSON(env.MEDIA, "data/lists.json", { lists: {} })).lists || {});
  if (!name) return { lists: all.map((l) => ({ name: l.name, entries: l.entries.length })) };
  const list = all.find((l) => l.name.toLowerCase() === name.toLowerCase());
  if (!list) throw new Error(`There's no list called “${name}”. ${all.length ? `Lists: ${all.map((l) => l.name).join(", ")}` : "There are no lists yet"}`);
  return { name: list.name, entries: list.entries.slice(-200).map((e) => trim({ title: e.title, place: e.place, note: e.note, from: e.from, added: day(e.at / 1000), original: e.url })) };
}

export async function overview(env) {
  const [counts, { tags, bin }, lists, state, index] = await Promise.all([
    env.DB.prepare("SELECT platform, category, COUNT(*) AS n FROM posts WHERE visible = 1 GROUP BY platform, category").all(),
    own(env), readJSON(env.MEDIA, "data/lists.json", { lists: {} }), readJSON(env.MEDIA, "data/state.json", {}), readJSON(env.MEDIA, "search/status.json", {}),
  ]);
  const sources = {}, categories = {};
  for (const r of counts.results || []) {
    const s = SOURCES[r.platform] || r.platform;
    sources[s] = (sources[s] || 0) + r.n;
    if (r.category) categories[r.category] = (categories[r.category] || 0) + r.n;
  }
  const mine = {};
  for (const t of Object.values(tags)) for (const name of t.add || []) mine[name] = (mine[name] || 0) + 1;
  const top = (o, n) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n));
  return { saves: Object.values(sources).reduce((a, b) => a + b, 0), not_counted: index.not_fetched ? `${index.not_fetched} more that X or Instagram wouldn't hand over, kept only as links` : undefined,
    sources, categories: top(categories, 60), lists: Object.values(lists.lists || {}).map((l) => l.name), own_tags: top(mine, 60),
    in_bin: Object.keys(bin).length, last_sync: state.last_run?.finished_at ? new Date(state.last_run.finished_at * 1000).toISOString() : undefined };
}

// A picture from a post: the photo, or a video's cover
export async function picture(env, id, n = 0) {
  const row = ID.test(id) ? (await rowsOf(env, [id])).get(id) : null;
  if (!row) throw new Error(`Nothing in the library has the id ${id}`);
  const m = (row.card.media || [])[n];
  if (!m) throw new Error(row.card.media?.length ? `It has ${row.card.media.length} picture${row.card.media.length > 1 ? "s" : ""} or videos, numbered from 0` : "It has no pictures");
  for (const key of m.type === "video" ? [m.poster, m.thumb] : [m.key, m.thumb]) {
    const obj = key && (await env.MEDIA.get(key));
    if (!obj || obj.size > 1.2e6) continue;
    const mime = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" }[key.split(".").pop().toLowerCase()];
    if (mime) return { mime, bytes: new Uint8Array(await obj.arrayBuffer()) };
  }
  throw new Error("That picture is too large to send, or missing");
}
