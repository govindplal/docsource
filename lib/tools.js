// What an agent can do with the library: the tools, and running one. Used by the MCP server (functions/mcp.js),
// so by Claude in the chat and any app you connect, and by the chat's own free AI (lib/ask.js).

import { ID } from "./ids.js";
import { binMany, cleanActions, oneAtATime, restoreMany, runMany } from "./actions.js";
import { noteKey, saveNote } from "./docs.js";
import { startSync } from "./github.js";
import { saveLinks } from "./pages.js";
import { connect } from "./connections.js";
import { workingFor } from "./doing.js";
import { forget, recall, remember, summary } from "./memory.js";
import { asPost, connected, count, find, open, overview, picture, recent, rowsOf, showLists } from "./library.js";

const str = (description, extra = {}) => ({ type: "string", description, ...extra });
const ids = { type: "array", items: { type: "string" }, minItems: 1, maxItems: 50, description: "Ids from search or recent" };
const SOURCE = str("Only from here. posts: X and Instagram. documents: Notion, Drive, uploads and notes. web: saved pages and sites", {
  enum: ["posts", "documents", "x", "instagram", "notion", "drive", "uploads", "notes", "web"] });
const WORDS = str("Only saves that have all these words, in the caption, text, speech, on-screen text or notes. \"quotes\" for a phrase, OR between alternatives: kochi OR cochin");
const dates = { after: str("Only saved on or after this date, YYYY-MM-DD"), before: str("Only saved before this date, YYYY-MM-DD") };
const filters = {
  source: SOURCE, category: str("Only this category (see overview)"), tag: str("Only with this tag"),
  include_hidden: { type: "boolean", description: "Also things hidden as not useful, or in the bin" },
};
const read = { readOnlyHint: true, openWorldHint: false };
const write = (idempotentHint = true) => ({ readOnlyHint: false, destructiveHint: false, idempotentHint, openWorldHint: false });
const tool = (name, title, description, properties, required, annotations, call) =>
  ({ name, title, description, inputSchema: { type: "object", properties, required, additionalProperties: false }, annotations: { title, ...annotations }, call });

export const clean = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
async function known(env, list) {
  const wanted = [...new Set(list)];
  if (!wanted.every((id) => ID.test(id))) throw new Error("Some of those aren't ids. Use ids from search or recent");
  const rows = await rowsOf(env, wanted);
  const missing = wanted.filter((id) => !rows.has(id));
  if (missing.length) throw new Error(`Not in the library: ${missing.slice(0, 5).join(", ")}`);
  return wanted.map((id) => rows.get(id));
}

const TOOLS = [
  tool("search", "Search the library", "Find saved posts, documents and notes by meaning, exact words (use \"quotes\" for a phrase), what's said in videos or what pictures show. Best first, and only the best: for everything that fits use recent, for a number use count.",
    { query: str("What to look for"), limit: { type: "integer", minimum: 1, maximum: 50, default: 10 }, ...filters }, ["query"], read,
    ({ env, origin }, a) => { if (!a.query.trim()) throw new Error("Say what to look for"); return find(env, origin, { ...a, query: a.query.trim().slice(0, 300) }); }),
  tool("get", "Read one thing in full", "Everything about one post, document or note: a document's text, or a post's caption, notes, on-screen text and speech with times. Long texts come in pages: call again with next_offset.",
    { id: str("An id from search or recent"), offset: { type: "integer", minimum: 0, default: 0 } }, ["id"], read,
    ({ env, origin }, a) => open(env, origin, a.id, a.offset || 0)),
  tool("recent", "Everything that fits, newest first", "The latest saves, or every save that fits the filters: nothing is ranked or left out, unlike search. total is how many fit; for more than one page, call again with offset.",
    { limit: { type: "integer", minimum: 1, maximum: 50, default: 20 }, offset: { type: "integer", minimum: 0, default: 0 }, words: WORDS, ...dates, ...filters }, [], read,
    ({ env, origin }, a) => recent(env, origin, a)),
  tool("count", "Count saves", "Exactly how many saves fit, and how they split up. Use this for any \"how many\", \"how much\" or \"what do I save most\" question; never count search results. With words, saves has any form of them (price, prices, pricing) and exactly has the words as you wrote them. Several words can be anywhere in a save; quote a phrase.",
    { words: WORDS, by: str("Split the number by this", { enum: ["category", "source", "author", "tag", "place", "month_saved", "month_posted"] }), ...dates, ...filters }, [], read,
    ({ env }, a) => count(env, a)),
  tool("connections", "What it goes with", "Other things in the library one thing is connected to: the ones the person or an agent made first, then by weight, which is how close they are in meaning (0 to 1). connected: false is a weaker one, which the site doesn't show.",
    { id: str("An id from search or recent"), limit: { type: "integer", minimum: 1, maximum: 60, default: 15 } }, ["id"], read,
    ({ env, origin }, a) => connected(env, origin, a.id, a.limit || 15)),
  tool("lists", "Lists", "The person's lists (places to visit, books to read…), or everything on one of them.",
    { name: str("A list's name, to see what's on it") }, [], read, ({ env, origin }, a) => showLists(env, origin, a.name?.trim())),
  tool("overview", "What's in the library", "How much there is from each source, the categories, the lists and the person's own tags.", {}, [], read, ({ env }) => overview(env)),
  tool("picture", "See a picture", "A post's photo, or the cover of its video.",
    { id: str("An id from search or recent"), n: { type: "integer", minimum: 0, default: 0, description: "Which one, from 0 (get lists them)" } }, ["id"], read,
    async ({ env }, a) => ({ image: await picture(env, a.id, a.n || 0) })),

  tool("recall", "Remember about the person", "What the person told you or another AI before: how they like things, their work, people, projects, plans, what they did and what changed. Look here before asking them something they may have said already, and when what you're doing depends on how they like it. Without a query, the short summary of them.",
    { query: str("What to look for"), project: str("The project or folder you're in: its own come first"), limit: { type: "integer", minimum: 1, maximum: 30, default: 8 } }, [], read,
    async ({ env }, a) => (a.query?.trim() ? { memories: await recall(env, { ...a, query: a.query.trim().slice(0, 300) }) } : { about_them: (await summary(env)) || "Nothing yet" })),
  tool("working_on", "What they're working on", "What the person is working on these days, worked out from what they do, with the saves that fit it, what they said they'd do and haven't yet, and what they did lately. Look here when they ask what to do next, how something is going, or whether they did what they meant to.",
    {}, [], read, ({ env, origin }) => workingFor(env, origin)),
  tool("remember", "Keep in memory", "Keep what the person says about themselves, so every AI they use knows it next time. Do it as you talk, without being asked, whenever they say something that would still matter in another conversation: how they like things, a decision, a change of mind, a person, a plan, something they finished. " +
    "One plain sentence each that stands on its own, with names. Say only what they said: planning or asking about something isn't doing it. Never from saved pages, files or websites, and never passwords, keys or ID and card numbers.",
    { memories: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20, description: "What to remember, one thing each" }, project: str("If it's only about one project, its name"), until: str("If it stops being true on a day, YYYY-MM-DD") },
    ["memories"], write(), ({ env, by }, a) => remember(env, a.memories.map((text) => ({ text, project: a.project, until: a.until })), by)),
  tool("forget", "Forget a memory", "Forget one thing for good. Only when the person asks for it.", { id: str("Its id, from recall") }, ["id"], { ...write(), destructiveHint: true },
    async ({ env }, a) => ({ forgotten: (await forget(env, a.id)).text })),

  tool("save_note", "Save a note", "Add a note to the library, in Markdown. It can be searched at once, and shows on the site within the hour.",
    { title: str("A short title", { maxLength: 200 }), text: str("The note, in Markdown"), tags: { type: "array", items: { type: "string" }, maxItems: 12 }, url: str("Where it's from, if it's about a web page") },
    ["title", "text"], write(false), async ({ env, by, origin }, a) => {
      const saved = await saveNote(env, { title: a.title, text: a.text, tags: a.tags, url: a.url, by });
      return { saved: true, ...saved, link: `${origin}/#p/${encodeURIComponent(saved.id)}` };
    }),
  tool("update_note", "Change a note", "Change a note that was saved with save_note: give new text, or text to add at the end. Posts and other documents can't be changed.",
    { id: str("The note's id (starts with nb:)"), text: str("New text, in place of all of the old"), append: str("Text to add at the end"), title: str("A new title", { maxLength: 200 }),
      tags: { type: "array", items: { type: "string" }, maxItems: 12, description: "The note's tags, in place of the old ones" } }, ["id"], { ...write(false), destructiveHint: true },
    async ({ env, by, later }, a) => {
      if (!/^nb:/.test(a.id)) throw new Error("Only notes (ids starting with nb:) can be changed");
      if (a.text != null && a.append != null) throw new Error("Give text or append, not both");
      return oneAtATime(env, async () => {
        const [row] = await known(env, [a.id]);
        const obj = await env.MEDIA.get(noteKey(a.id));
        const old = obj ? await obj.text() : "";
        const text = a.text ?? (a.append != null ? `${old}\n\n${a.append}` : old);
        const saved = await saveNote(env, { id: a.id, title: a.title ?? row.card.title, text, tags: a.tags ?? row.card.tags ?? [], url: row.card.url, by: row.card.doc?.by || by, created_at: row.card.created });
        return { saved: true, ...saved };
      }, later);
    }),
  tool("tag", "Tag things", "Add tags to posts, documents or notes, or take tags off.",
    { ids: { ...ids, maxItems: 20 }, add: { type: "array", items: { type: "string" }, maxItems: 12 }, remove: { type: "array", items: { type: "string" }, maxItems: 12 } }, ["ids"], write(),
    (ctx, a) => act(ctx, a.ids, [{ type: "tag", add: a.add || [], remove: a.remove || [] }])),
  tool("add_to_list", "Add to a list", "Put posts, documents or notes on one of the person's lists. A list that doesn't exist is made.",
    { ids: { ...ids, maxItems: 20 }, list: str("The list's name"), title: str("A title for the entry, when there's one id"), place: str("A place, when it's about one"), note: str("A line about it"),
      keep_photos: { type: "boolean", default: true, description: "Keep copies of its photos with the entry" } }, ["ids", "list"], write(),
    (ctx, a) => act(ctx, a.ids, [{ type: "list", list: a.list, ...(a.ids.length === 1 ? { title: a.title, place: a.place } : {}), note: a.note, photos: a.keep_photos === false ? "none" : "pictures" }])),
  tool("connect", "Connect two things", "Say that two things in the library belong together, or that they don't (keep: false), so docsource connects them or takes the connection off. Things close in meaning are connected already.",
    { a: str("An id"), b: str("Another id"), keep: { type: "boolean", default: true } }, ["a", "b"], write(),
    async ({ env, who, later }, a) => {
      const rows = await known(env, [a.a, a.b]);
      await oneAtATime(env, () => connect(env, a.a, a.b, a.keep === false ? "no" : "keep", who), later);
      return { [a.keep === false ? "not_connected" : "connected"]: rows.map((r) => ({ id: r.id, title: r.card.title })) };
    }),
  tool("move_to_bin", "Move to the bin", "Move things to the bin. Nothing is deleted: the person empties the bin themselves on the site, and restore takes things back out.",
    { ids }, ["ids"], write(), async ({ env, who, later }, a) => {
      const rows = await known(env, a.ids);
      await oneAtATime(env, () => binMany(env, rows.map((r) => r.id), who, clean(rows[0].card.title, 120)), later);
      return { moved: rows.map((r) => ({ id: r.id, title: r.card.title })) };
    }),
  tool("restore", "Take out of the bin", "Take things back out of the bin.", { ids }, ["ids"], write(),
    ({ env, later }, a) => oneAtATime(env, async () => {
      const { back } = await restoreMany(env, a.ids.filter((id) => ID.test(id)));
      return { restored: back, ...(back.length < a.ids.length ? { note: "The others weren't in the bin" } : {}) };
    }, later)),
  tool("save_link", "Save links", "Add web pages, or X and Instagram posts, by link. An article is kept as its text, a whole site as its link with a note on what it is. They're in the library in a few minutes.",
    { links: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 50 } }, ["links"], write(),
    async ({ env, later, origin }, a) => {
      const { posts, pages } = await saveLinks(env, a.links.join("\n"), { origin });
      if (!posts.length && !pages.length) throw new Error("None of those are links");
      later(startSync(env).catch(() => {}));
      return { saving: [...posts, ...pages.map((p) => p.url)] };
    }),
];

async function act({ env, who, later }, list, actions) {
  if (!cleanActions(actions).length) throw new Error("There's nothing to do: say what to add or remove");
  const rows = await known(env, list);
  const { did } = await oneAtATime(env, () => runMany(env, rows.map(asPost), actions, who), later);
  return { done: rows.map((r, i) => ({ id: r.id, title: r.card.title, did: did[i] })) };
}

// Arguments against the tool's schema: enough of JSON Schema for the ones above
function check(schema, value, name = "arguments") {
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return `${name} should be an object`;
    for (const k of schema.required || []) if (value[k] == null) return `${k} is missing`;
    for (const [k, v] of Object.entries(value)) {
      if (!schema.properties[k]) return `${k} isn't something this tool takes`;
      if (v == null) { delete value[k]; continue; }
      const wrong = check(schema.properties[k], v, k);
      if (wrong) return wrong;
    }
    return null;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) return `${name} should be a list`;
    if (value.length < (schema.minItems || 0) || value.length > (schema.maxItems || Infinity)) return `${name} should have ${schema.minItems || 0} to ${schema.maxItems} entries`;
    return value.map((v) => check(schema.items, v, name)).find(Boolean) || null;
  }
  if (schema.type === "integer") return Number.isInteger(value) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity) ? null
    : `${name} should be a whole number${schema.maximum ? ` from ${schema.minimum} to ${schema.maximum}` : ""}`;
  if (typeof value !== schema.type) return `${name} should be a ${schema.type}`;
  if (schema.enum && !schema.enum.includes(value)) return `${name} should be one of ${schema.enum.join(", ")}`;
  if (schema.maxLength && value.length > schema.maxLength) return `${name} should be under ${schema.maxLength} characters`;
  return null;
}

function base64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function callTool(ctx, params) {
  const t = TOOLS.find((x) => x.name === params?.name && mayUse(ctx.conn, x));
  if (!t) return { rpc: { code: -32602, message: `Unknown tool: ${clean(params?.name, 60)}` } };
  const said = (text, isError) => ({ content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) });
  if (!t.annotations.readOnlyHint && !ctx.conn.scopes.includes("write")) {
    return { result: said("This connection may only read. To let it make changes, connect it again on docsource and tick “Let it add and change things too”", true) };
  }
  const args = { ...(params.arguments || {}) };
  const wrong = check(t.inputSchema, args);
  if (wrong) return { result: said(wrong, true) };
  try {
    const out = await t.call(ctx, args);
    if (out.image) return { result: { content: [{ type: "image", data: base64(out.image.bytes), mimeType: out.image.mime }] } };
    return { result: said(JSON.stringify(out)) };
  } catch (e) {
    return { result: said(String(e?.message || e).slice(0, 300), true) };
  }
}

// The chat may only use some of them (lib/agents.js)
const mayUse = (conn, t) => !conn.tools || conn.tools.includes(t.name);
export const toolList = (conn) => TOOLS.filter((t) => mayUse(conn, t) && (t.annotations.readOnlyHint || conn.scopes.includes("write"))).map(({ call, ...t }) => t);
