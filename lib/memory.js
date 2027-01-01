// What docsource remembers about you, for its own chat and every agent you connect. In D1, apart from what you saved.
//
//   memories   one thing each. `lasts`: always, now or past, decided when it's thought over ("" until then). Something
//              that changed isn't overwritten: the old one says what replaced it. "heard" rows are what you typed in
//              the chat, kept only until the next time it thinks
//   about_you  the short summary every AI starts with: "always" lines and "worked_out" ones, each with the memories
//              behind it. New lines wait until you keep them. What's true right now comes straight from memories
//
// Thinking it over (think) sorts out what's new, then looks for what to add to the summary. Claude does it if it's
// connected, else the free AI. A line without real memories behind it is dropped by the code, not left to the AI.

import { isQuestion } from "../site/chat.js";
import { readJSON } from "./actions.js";
import { count } from "./library.js";
import { callModal } from "./modal.js";
import { embed, terms } from "./search.js";
import { usedUp } from "./sync-key.js";

const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const BATCH = 24; // new things thought over at once
export const DAY = 86400e3;
const DUE = "data/summary_due.json"; // something changed, and the summary hasn't been looked at since
export const CURRENT = "replaced_by IS NULL AND lasts != 'heard'";
const LIVE = `${CURRENT} AND (until IS NULL OR until > ?1)`;
const SECRET = /\b(sk|pk|ghp|gho|github_pat|xox[abp]|dsk|dsr)[-_][-_A-Za-z0-9]{12,}|\bAKIA[A-Z0-9]{12,}|-----BEGIN|\b(?:\d[ -]?){13,19}\b|\b(password|passcode|pin|cvv|otp)\s*(is|:|=)/i;

const made = new WeakSet();
export async function ready(env) {
  if (!env.DB) throw new Error("Memory needs the D1 database");
  if (made.has(env.DB)) return;
  await env.DB.batch([
    "CREATE TABLE IF NOT EXISTS memories (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, text TEXT NOT NULL, lasts TEXT NOT NULL DEFAULT '', project TEXT NOT NULL DEFAULT '', by TEXT, at INTEGER NOT NULL, until INTEGER, replaced_by TEXT, seen INTEGER NOT NULL DEFAULT 0)",
    "CREATE VIRTUAL TABLE IF NOT EXISTS memory_words USING fts5(text, tokenize = 'porter unicode61 remove_diacritics 2')",
    "CREATE TABLE IF NOT EXISTS about_you (id TEXT PRIMARY KEY, part TEXT NOT NULL, text TEXT NOT NULL, because TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'waiting', at INTEGER NOT NULL)",
  ].map((sql) => env.DB.prepare(sql)));
  made.add(env.DB);
}
export const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results || [];
export const newId = () => `m_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
export const tidy = (s, n = 600) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
export const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const parse = (s) => { const t = Date.parse(s || ""); return Number.isFinite(t) ? t : null; };

// ---------- keeping, finding, forgetting ----------
const vectorOf = (id, values) => ({ id, values, namespace: "memory" });
async function index(env, rows) {
  await env.DB.batch(rows.map((r) => env.DB.prepare("INSERT OR REPLACE INTO memory_words (rowid, text) SELECT n, text FROM memories WHERE id = ?1").bind(r.id)));
  if (!env.VECTORS || !env.AI) return;
  // Without its vector a memory is still found by its words
  const vectors = await embed(env, rows.map((r) => `title: none | text: ${r.text}`)).catch(() => []);
  if (vectors.length === rows.length) await env.VECTORS.upsert(rows.map((r, i) => vectorOf(r.id, vectors[i]))).catch(() => {});
}

// things: texts, or { text, project, until, at }. Returns what was saved and what it knew already
export async function remember(env, things, by) {
  await ready(env);
  const wanted = things.map((t) => (typeof t === "string" ? { text: t } : t)).map((t) => ({ ...t, text: tidy(t.text) })).filter((t) => t.text);
  if (wanted.some((t) => SECRET.test(t.text))) throw new Error("That looks like a password, key or card number. Those are never remembered");
  const known = new Set((await all(env, `SELECT lower(text) AS t FROM memories WHERE ${CURRENT} AND lower(text) IN (SELECT value FROM json_each(?1))`,
    JSON.stringify(wanted.map((t) => t.text.toLowerCase())))).map((r) => r.t));
  const rows = [];
  for (const t of wanted) {
    if (known.has(t.text.toLowerCase())) continue;
    known.add(t.text.toLowerCase());
    rows.push({ id: newId(), text: t.text, project: tidy(t.project, 60), by, at: parse(t.at) ?? Date.now(), until: parse(t.until) });
  }
  for (let i = 0; i < rows.length; i += 16) {
    const some = rows.slice(i, i + 16);
    await env.DB.batch(some.map((r) => env.DB.prepare("INSERT INTO memories (id, text, project, by, at, until) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
      .bind(r.id, r.text, r.project, r.by, r.at, r.until)));
    await index(env, some);
  }
  return { saved: rows.map(({ id, text }) => ({ id, text })), known_already: wanted.length - rows.length };
}

// What you say about yourself in the chat, to Claude Code (functions/api/heard.js) or on an AI's website (the
// extension): kept as you typed it until it's thought over. Only your own words, never an answer or a saved page
export async function hear(env, message, { by = "chat", project = "" } = {}) {
  const said = message.split(/(?<=[.!?])\s+|\n+/).filter((s) => /\b(i|i'm|i've|i'll|my|me|we|our)\b/i.test(s) && !/\?\s*$/.test(s) && !isQuestion(s)).join(" ");
  if (said.length < 12 || SECRET.test(said)) return;
  await ready(env);
  await env.DB.prepare("INSERT INTO memories (id, text, lasts, by, project, at) VALUES (?1, ?2, 'heard', ?3, ?4, ?5)").bind(newId(), tidy(said, 2000), by, tidy(project, 60), Date.now()).run();
}

// The ids closest to a text, by words and by meaning, best first. returnValues is what makes Vectorize score exactly
async function closest(env, text, vector, limit) {
  const { quoted, each } = terms(text);
  const [words, meaning] = await Promise.all([
    quoted.length + each.length ? all(env, "SELECT m.id FROM memory_words w JOIN memories m ON m.n = w.rowid WHERE memory_words MATCH ?1 ORDER BY w.rank LIMIT 20", [...quoted, ...each].join(" OR ")) : [],
    vector && env.VECTORS ? env.VECTORS.query(vector, { topK: 20, namespace: "memory", returnValues: true, returnMetadata: "none" }).then((r) => r.matches || [], () => []) : [],
  ]);
  const score = new Map();
  for (const list of [words, meaning]) list.forEach((m, i) => score.set(m.id, (score.get(m.id) || 0) + 1 / (8 + i)));
  return [...score].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
}

const rowsOf = (env, ids) => all(env, `SELECT * FROM memories WHERE ${CURRENT} AND id IN (SELECT value FROM json_each(?1))`, JSON.stringify(ids));

export async function recall(env, { query, project, limit = 8 }) {
  await ready(env);
  const [vector] = env.AI ? await embed(env, [`task: search result | query: ${query}`]).catch(() => []) : [];
  const ids = await closest(env, query, vector, 40);
  const [rows, before] = await Promise.all([rowsOf(env, ids),
    all(env, "SELECT text, at, replaced_by FROM memories WHERE replaced_by IN (SELECT value FROM json_each(?1)) ORDER BY at DESC", JSON.stringify(ids))]);
  const place = (r) => ids.indexOf(r.id) - (project && r.project.toLowerCase() === project.toLowerCase() ? 5 : 0); // this project's a little higher
  return rows.sort((a, b) => place(a) - place(b)).slice(0, limit).map((r) => {
    const old = before.filter((b) => b.replaced_by === r.id).map((b) => `${b.text} (${day(b.at)})`);
    return { id: r.id, text: r.text, said: day(r.at), by: r.by, ...(r.project ? { project: r.project } : {}),
      ...(r.until ? { [r.until > Date.now() ? "until" : "over_since"]: day(r.until) } : {}), ...(old.length ? { before: old } : {}) };
  });
}

const cites = "EXISTS (SELECT 1 FROM json_each(about_you.because) WHERE value IN (SELECT value FROM json_each(?1)))";
const uncite = (env, ids) => env.DB.prepare(`DELETE FROM about_you WHERE state != 'wrong' AND ${cites}`).bind(JSON.stringify(ids));

const drop = (env, ids) => ["DELETE FROM memory_words WHERE rowid IN (SELECT n FROM memories WHERE id IN (SELECT value FROM json_each(?1)))",
  "DELETE FROM memories WHERE id IN (SELECT value FROM json_each(?1))"].map((sql) => env.DB.prepare(sql).bind(JSON.stringify(ids)));

export async function forget(env, id) {
  await ready(env);
  const row = await env.DB.prepare("SELECT * FROM memories WHERE id = ?1").bind(id).first();
  if (!row) throw new Error("There's no memory with that id. Use one from recall");
  // With what it replaced, which nothing would show any more
  const ids = (await all(env, "WITH RECURSIVE old(id) AS (SELECT ?1 UNION SELECT m.id FROM memories m JOIN old ON m.replaced_by = old.id) SELECT id FROM old", id)).map((r) => r.id);
  await env.DB.batch([uncite(env, ids), ...drop(env, ids)]);
  await env.VECTORS?.deleteByIds(ids).catch(() => {});
  await env.MEDIA.put(DUE, "{}"); // a line that rested on it is gone, and what else it said may still be true
  return row;
}

export async function edit(env, id, text) {
  text = tidy(text);
  if (!text || SECRET.test(text)) throw new Error(text ? "That looks like a password, key or card number" : "Write something first");
  await ready(env);
  await env.DB.batch([env.DB.prepare("UPDATE memories SET text = ?2, lasts = '', seen = 0 WHERE id = ?1").bind(id, text), uncite(env, [id])]);
  await index(env, [{ id, text }]);
}

export async function forgetAll(env) {
  await ready(env);
  const ids = (await all(env, "SELECT id FROM memories")).map((r) => r.id);
  await env.DB.batch(["memories", "memory_words", "about_you"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  for (let i = 0; env.VECTORS && i < ids.length; i += 500) await env.VECTORS.deleteByIds(ids.slice(i, i + 500));
}

// ---------- the summary ----------
export async function aboutYou(env) {
  await ready(env);
  const now = Date.now();
  const [lines, current] = await Promise.all([
    all(env, "SELECT * FROM about_you ORDER BY part, at"),
    // What isn't thought over yet counts too, so the next conversation knows it at once
    all(env, `SELECT * FROM memories WHERE ${LIVE} AND lasts IN ('now', '') AND at > ?2 ORDER BY at DESC LIMIT 12`, now, now - 60 * DAY),
  ]);
  const of = (part, state) => lines.filter((l) => l.part === part && l.state === state).map((l) => ({ ...l, because: JSON.parse(l.because) }));
  return { always: of("always", "kept"), now: current, worked_out: of("worked_out", "kept"), waiting: [...of("always", "waiting"), ...of("worked_out", "waiting")] };
}

// As an AI reads it, under about 1,000 tokens. Empty when nothing is known yet
export async function summary(env) {
  const [{ always, now, worked_out }, doing] = await Promise.all([aboutYou(env).catch(() => ({ always: [], now: [], worked_out: [] })), all(env, "SELECT what FROM doing WHERE state = 'now' ORDER BY at").then((r) => r.map((d) => d.what), () => [])]); // lib/doing.js
  const part = (head, list, room) => {
    let out = "";
    for (const l of list) if (out.length + l.length < room) out += `- ${l}\n`;
    return out && `${head}\n${out}`;
  };
  return [part("These days they're, as worked out from what they do:", doing, 300), part("Always true:", always.map((l) => l.text), 2200),
    part("Right now:", now.map((m) => `${m.text} (${day(m.at)}${m.until ? `, until ${day(m.until)}` : ""}${m.project ? `, ${m.project}` : ""})`), 1200),
    part("Worked out from what they've said, so a guess:", worked_out.map((l) => l.text), 800)].filter(Boolean).join("\n").trim();
}

// ids: lines to keep, or one that isn't right. A wrong one is remembered, so it isn't worked out again
export async function judge(env, ids, right) {
  await ready(env);
  await env.DB.prepare("UPDATE about_you SET state = ?2 WHERE id IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(ids), right ? "kept" : "wrong").run();
}

// ---------- thinking it over ----------
export const int = { type: "integer" }, str = { type: "string" }, list = (items) => ({ type: "array", items });
export const obj = (properties) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const LASTS = { type: "string", enum: ["always", "now", "past"] };
const SORT = obj({ things: list(obj({ n: int, keep: { type: "boolean" }, lasts: LASTS, until: str, replaces: list(int), same_as: int })),
  heard: list(obj({ n: int, text: str, project: str, lasts: LASTS, until: str, replaces: list(int), same_as: int })) });
const LINES = obj({ always: list(obj({ text: str, because: list(int) })), worked_out: list(obj({ text: str, because: list(int) })) });

const SORTING = `You keep one person's memory in order. You get numbered things: NEW ones, OLDER ones they might touch, and sometimes HEARD, which is what they typed to an AI.

For every NEW thing, one entry in "things" with its number as n:
- lasts: "always" if it will likely still be true in months (who they are, how they like things, people, skills, how they work, lasting decisions). "now" if it's about the present (what they're working on, plans, trips, waiting for something). "past" if it's something that happened or is over
- until: the day it stops being true, as YYYY-MM-DD, when it says or clearly means one ("exam tomorrow", "in Goa until Sunday"). Otherwise ""
- replaces: numbers of things this makes untrue, because something changed, was corrected or they changed their mind. Only about the very same thing: people, projects and places with similar names are different ones. More detail about something doesn't replace it. The later date wins: never replace something with a later date
- same_as: the number of a thing that already says the same, or 0
- keep: false only if it says nothing worth knowing later

For HEARD, one entry in "heard" for each thing worth remembering that they say about themselves, their work, people or how they like things, with n the number it came from. text: one plain sentence that stands on its own, without "the user". Requests, questions, instructions for the task in hand and what they only ask about aren't facts, and nor is anything they pasted. What they decided, finished or plan is. Often there's nothing, so give an empty list.

Talking about something, planning it or wanting it isn't doing it: "I'll start the course on Monday" is "Plans to start the course on Monday", never "Started the course".`;

const SUMMING = `You write the short summary of one person that every AI they use reads before talking to them. You get their numbered memories, the lines the summary has already, and lines they said are wrong.

"always": lines to add about what stays true and helps in almost any conversation: who they are, their work, how they like to be helped, people who matter, long-running projects, firm decisions. Join things that belong together into one line. About 20 lines in all, counting the ones there already.

"worked_out": up to 5 lines to add that nobody wrote down, which you see only by connecting separate memories: a pattern in what they choose, what drives them, how they decide, where what they want and what they do pull apart. A good one changes how you'd help them. Each needs at least two memories about different things, and must still be true if you read those again. If it only repeats or joins memories, it isn't one. If the evidence is thin, leave it out. Nothing about health, state of mind, religion, politics, sexuality or money troubles, unless they said it themselves.

because: the numbers of the memories a line rests on, all of them and no others. Never write anything the memories don't say. Later dates win over earlier ones. People, projects and places with similar names are different ones. Plans aren't things they did.
Don't add what a line there already says, or anything like a line they said is wrong. Nothing to add is a fine answer: empty lists.
Each line: one plain sentence under 200 characters, no "the user", specific, with names.`;

const readJSONIn = (text) => JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
// Nothing holds the AI to the format, and one odd value mustn't stop everything after it
export const listOf = (v) => (Array.isArray(v) ? v.filter((x) => x != null) : []);
const lastsOf = (v) => (LASTS.enum.includes(v) ? v : "now");

// Claude if it's connected and can, else the free AI. The format is asked for in words: held to a schema, Gemma pads
// its answer with blank space until it's cut off
export async function ask(env, instructions, prompt, schema) {
  const system = `${instructions}\n\nAnswer with only compact JSON on one line, that fits this schema:\n${JSON.stringify(schema)}`;
  const config = await readJSON(env.MEDIA, "config/chat.json", null);
  if (config?.ready && !(config.until > Date.now())) {
    try {
      const r = await callModal(env, "config/chat.json", "/think", { system, prompt }, AbortSignal.timeout(110e3));
      return readJSONIn((await r.json()).text);
    } catch { /* the free one then */ }
  }
  // Now and then it thinks without end: then once more, without thinking first
  for (const enable_thinking of [true, false]) {
    let timer;
    try {
      const res = await Promise.race([
        env.AI.run(MODEL, { messages: [{ role: "system", content: system }, { role: "user", content: prompt }], temperature: 0, max_completion_tokens: 6000, chat_template_kwargs: { enable_thinking } }),
        new Promise((_, no) => { timer = setTimeout(() => no(new Error("The AI took too long")), 75e3); })]);
      return readJSONIn(res?.choices?.[0]?.message?.content || "");
    } catch (e) { if (!enable_thinking || usedUp(e?.message)) throw e; } finally { clearTimeout(timer); }
  }
}

export const FAILED = "data/think_failed.json"; // the clock leaves it for 6 hours then, so trying doesn't use up the free AI
export async function resting(env) {
  const failed = await env.MEDIA.head(FAILED);
  return !!failed && Date.now() - new Date(failed.uploaded).getTime() < 6 * 3600e3;
}

// One round: some new things, or the summary once they're all sorted. `quiet`: only once you've stopped for a while,
// or a lot has piled up. Returns { more } when there's more to do
export async function think(env, { quiet = false } = {}) {
  await ready(env);
  const [{ n, last }] = await all(env, "SELECT COUNT(*) AS n, MAX(at) AS last FROM memories WHERE seen = 0");
  const due = !n && (await env.MEDIA.head(DUE));
  if (!n && !due) return { thought: 0, more: await mean(env) };
  if (quiet && n && n < 20 && Date.now() - last < 10 * 60e3) return { thought: 0, more: false, reason: "waiting until it's quiet" };
  if (quiet && (await resting(env))) return { thought: 0, more: false, reason: "it failed a while ago" };
  const lock = "data/thinking.json", held = await env.MEDIA.head(lock);
  if (held && Date.now() - new Date(held.uploaded).getTime() > 5 * 60e3) await env.MEDIA.delete(lock); // left behind
  if (!(await env.MEDIA.put(lock, "{}", { onlyIf: new Headers({ "if-none-match": "*" }) }))) return { thought: 0, more: false, reason: "already thinking" };
  try {
    if (due) {
      await sum(env);
      await env.MEDIA.delete(DUE);
      return { thought: 0, more: true };
    }
    const fresh = await all(env, "SELECT * FROM memories WHERE seen = 0 ORDER BY at, n LIMIT ?1", BATCH);
    await sort(env, fresh);
    await env.MEDIA.put(DUE, "{}");
    return { thought: fresh.length, more: true };
  } catch (e) {
    if (!usedUp(e?.message)) await env.MEDIA.put(FAILED, "{}");
    throw e;
  } finally { await env.MEDIA.delete(lock); }
}

// Last, their meanings: Claude can sort things while the free AI, which finds by meaning, is used up. seen: 1 is
// sorted, 2 has its meaning in too. Says whether it did some
async function mean(env) {
  const rows = await all(env, "SELECT id, text FROM memories WHERE seen = 1 LIMIT ?1", BATCH);
  if (!rows.length || !env.VECTORS || !env.AI) return false;
  const vectors = await embed(env, rows.map((r) => `title: none | text: ${r.text}`)).catch(() => []);
  if (vectors.length !== rows.length) return false;
  await env.VECTORS.upsert(rows.map((r, i) => vectorOf(r.id, vectors[i])));
  await env.DB.prepare("UPDATE memories SET seen = 2 WHERE seen = 1 AND id IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(rows.map((r) => r.id))).run();
  return true;
}

const line = (r, i) => `${i + 1}. [${day(r.at)}${r.project ? `, ${r.project}` : ""}] ${r.text}`;

async function sort(env, fresh) {
  const vectors = env.AI && env.VECTORS ? await embed(env, fresh.map((r) => `title: none | text: ${r.text}`)).catch(() => []) : [];
  const near = await Promise.all(fresh.map((r, i) => closest(env, r.text, vectors[i], 6)));
  const here = new Set(fresh.map((r) => r.id));
  const older = await rowsOf(env, [...new Set(near.flat())].filter((id) => !here.has(id)).slice(0, 60));
  const things = [...fresh, ...older]; // number n is things[n - 1]
  const part = (head, keep) => { const some = things.map((r, i) => [r, i]).filter(([r]) => keep(r)).map(([r, i]) => line(r, i)); return some.length ? `${head}\n${some.join("\n")}` : ""; };
  const said = await ask(env, SORTING, [`Today is ${day(Date.now())}.`, part("NEW", (r) => here.has(r.id) && r.lasts !== "heard"),
    part("HEARD", (r) => r.lasts === "heard"), part("OLDER", (r) => !here.has(r.id))].filter(Boolean).join("\n\n"), SORT);

  const gone = new Map(), again = new Set(); // id → what replaced it, and the ones that only say something again
  const settle = (own, a) => {
    const same = things[a.same_as - 1];
    if (same && same.id !== own.id && same.lasts !== "heard" && !gone.has(same.id) && !again.has(same.id)) { again.add(own.id); return; }
    for (const n of listOf(a.replaces)) {
      const old = things[n - 1];
      if (old && old.id !== own.id && old.lasts !== "heard" && old.at <= own.at && gone.get(own.id) !== old.id && !again.has(old.id)) gone.set(old.id, own.id);
    }
  };
  const writes = [], added = [];
  for (const a of listOf(said.things)) {
    const r = fresh[a.n - 1];
    if (!r || r.lasts === "heard") continue;
    if (a.keep === false) { writes.push(env.DB.prepare("UPDATE memories SET lasts = 'past' WHERE id = ?1").bind(r.id)); continue; }
    settle(r, a);
    writes.push(env.DB.prepare("UPDATE memories SET lasts = ?2, until = COALESCE(until, ?3) WHERE id = ?1").bind(r.id, lastsOf(a.lasts), parse(a.until)));
  }
  for (const h of listOf(said.heard)) {
    const from = fresh[h.n - 1], text = tidy(h.text);
    if (from?.lasts !== "heard" || !text) continue;
    const r = { id: newId(), text, project: tidy(h.project, 60) || from.project, at: from.at };
    settle(r, h);
    if (again.has(r.id)) continue; // known already
    added.push(r);
    writes.push(env.DB.prepare("INSERT INTO memories (id, text, lasts, project, by, at, until, seen) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1)").bind(r.id, text, lastsOf(h.lasts), r.project, from.by, r.at, parse(h.until)));
  }
  for (const [id, by] of gone) writes.push(env.DB.prepare("UPDATE memories SET replaced_by = ?2 WHERE id = ?1").bind(id, by));
  if (gone.size) writes.push(uncite(env, [...gone.keys()]));
  const over = [...again, ...fresh.filter((r) => r.lasts === "heard").map((r) => r.id)];
  writes.push(...drop(env, over), env.DB.prepare("UPDATE memories SET seen = 1 WHERE id IN (SELECT value FROM json_each(?1))").bind(JSON.stringify([...here])));
  await env.DB.batch(writes);
  if (again.size) await env.VECTORS?.deleteByIds([...again]).catch(() => {});
  if (added.length) await index(env, added);
}

async function sum(env) {
  const now = Date.now();
  const [rows, lines, saves] = await Promise.all([
    all(env, `SELECT * FROM memories WHERE ${LIVE} ORDER BY CASE lasts WHEN 'always' THEN 0 WHEN 'now' THEN 1 ELSE 2 END, at DESC LIMIT 300`, now),
    all(env, "SELECT * FROM about_you ORDER BY at"),
    count(env, { by: "category" }).then((c) => Object.entries(c.split || {}).slice(0, 6).map(([k, n]) => `${k} ${n}`).join(", "), () => ""),
  ]);
  if (rows.length < 3) return;
  const some = (head, list) => (list.length ? `${head}\n${list.map((l) => `- ${l.text}`).join("\n")}` : "");
  const said = await ask(env, SUMMING, [`Today is ${day(now)}.`, `MEMORIES\n${rows.map(line).join("\n")}`,
    saves && `What they save most, a hint of what interests them and nothing more: ${saves}`,
    some("LINES THERE ALREADY", lines.filter((l) => l.state !== "wrong")), some("LINES THEY SAID ARE WRONG", lines.filter((l) => l.state === "wrong"))].filter(Boolean).join("\n\n"), LINES);
  const there = new Set(lines.map((l) => l.text.toLowerCase())), writes = [];
  for (const [part, atLeast, most] of [["always", 1, 25], ["worked_out", 2, 5]]) {
    for (const l of listOf(said[part]).slice(0, most)) {
      const text = tidy(l.text, 260), because = [...new Set(listOf(l.because).map((n) => rows[n - 1]?.id).filter(Boolean))];
      if (!text || because.length < atLeast || there.has(text.toLowerCase())) continue;
      there.add(text.toLowerCase());
      writes.push(env.DB.prepare("INSERT INTO about_you (id, part, text, because, at) VALUES (?1, ?2, ?3, ?4, ?5)").bind(newId(), part, text, JSON.stringify(because), now));
    }
  }
  if (writes.length) await env.DB.batch(writes);
}

// ---------- for the page ----------
export async function waiting(env) { // the site asks every time it opens, so no setting up first: no table yet is none
  try { return (await env.DB.prepare("SELECT COUNT(*) AS n FROM about_you WHERE state = 'waiting'").first()).n; } catch { return 0; }
}

// Every memory and line of the summary, as you'd keep them (site/yours.js)
export async function everything(env) {
  await ready(env);
  const [memories, about] = await Promise.all([all(env, `SELECT id, text, project, by, at, until, lasts, replaced_by FROM memories WHERE lasts != 'heard' ORDER BY at`), all(env, "SELECT part, text, state, at FROM about_you ORDER BY at")]);
  return { memories: memories.map((m) => ({ ...m, at: day(m.at), until: m.until ? day(m.until) : undefined })), about_you: about.map((l) => ({ ...l, at: day(l.at) })) };
}

export async function page(env, q) {
  const [you, [{ n, unseen }]] = [await aboutYou(env), await all(env, `SELECT COUNT(*) AS n, SUM(seen = 0) AS unseen FROM memories WHERE replaced_by IS NULL`)];
  const found = q ? await closest(env, q, (await embed(env, [`task: search result | query: ${q}`]).catch(() => []))[0], 40) : null;
  const shown = found ? (await rowsOf(env, found)).sort((a, b) => found.indexOf(a.id) - found.indexOf(b.id)) : await all(env, `SELECT * FROM memories WHERE ${CURRENT} ORDER BY at DESC, n DESC LIMIT 40`);
  const lines = [...you.always, ...you.worked_out, ...you.waiting];
  const sources = new Map((await rowsOf(env, lines.flatMap((l) => l.because))).map((r) => [r.id, r]));
  const why = (l) => ({ ...l, because: l.because.map((id) => sources.get(id)).filter(Boolean) });
  return { always: you.always.map(why), now: you.now, worked_out: you.worked_out.map(why), waiting: you.waiting.map(why), memories: shown, total: n, unseen: unseen || 0 };
}
