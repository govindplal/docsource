// Turns what you tell the AI about a post ("add this to my places to visit, keep the photos and
// remove the post") into a plan of actions, and says whether to do the same to similar posts
// from now on. Nothing changes here: you see the plan and confirm it (act.js does it).
//
// The AI runs on Modal (cloud/brain.py), on its credits: POST answers at once with { pending: call },
// and the page asks GET ?call=… until the plan is ready (the GPU may take a minute or two to start).
// POST { warm: true } starts the GPU while you type. If Modal can't be reached, Workers AI plans instead.

import { cleanActions, describe, readJSON } from "../../lib/actions.js";
import { DOCS, ID, SOURCES } from "../../lib/ids.js";

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const CATEGORIES = [
  "AI and Claude", "Coding and dev tools", "Projects to build", "Design and UI", "Video editing and motion",
  "Content and social media", "Jobs and career", "Business and marketing", "Learning and productivity",
  "Money and investing", "Places to visit", "Food and restaurants", "Health and fitness", "Things to buy",
  "Other useful", "Just for fun",
];

// A checklist, one field per kind of action, so the model weighs each part of what you said
const SCHEMA = {
  type: "object",
  properties: {
    parts: { type: "array", items: { type: "string" } },
    reply: { type: "string" },
    list: {
      type: "object",
      properties: {
        add: { type: "boolean" }, list: { type: "string" }, title: { type: "string" }, note: { type: "string" },
        place: { type: "string" }, photos: { type: "string", enum: ["pictures", "all", "none"] },
      },
      required: ["add", "list", "title", "note", "place", "photos"],
    },
    tags: {
      type: "object",
      properties: { add: { type: "array", items: { type: "string" } }, remove: { type: "array", items: { type: "string" } } },
      required: ["add", "remove"],
    },
    keep: { type: "string", enum: ["", "hide", "show"] },
    group: { type: "object", properties: { change: { type: "boolean" }, name: { type: "string" } }, required: ["change", "name"] },
    show_as: { type: "string", enum: ["", "media", "content"] },
    bin: { type: "boolean" },
    rule: {
      type: "object",
      properties: {
        make: { type: "boolean" }, name: { type: "string" },
        categories: { type: "array", items: { type: "string", enum: CATEGORIES } },
        condition: { type: "string" }, check: { type: "string", enum: ["category", "ai"] },
      },
      required: ["make", "name", "categories", "condition", "check"],
    },
  },
  required: ["parts", "reply", "list", "tags", "keep", "group", "show_as", "bin", "rule"],
};

const SYSTEM = `You help one person organise their saved Instagram and X posts in docsource. They tell you what to do with the post they're looking at, and you fill in a checklist.
- parts: first, each separate thing they asked for, in a few words ("tag it weekend trip", "tag it kerala", "add it to places I want to visit"). Then reply, then the checklist, so that every part is in it.
- reply: one short sentence saying what you'll do, in plain words. If nothing they asked can be done with this checklist, say why, and leave the checklist doing nothing.
Every other field starts as doing nothing (add false, empty lists, "", false). Change a field only for one of the parts, so that nothing they didn't ask for happens: "tag this kerala" only adds the tag "kerala", with no list and no change to where it's kept.
- list: only when they ask to add, save or put it in a list (lists are things like "Places I want to visit", "Restaurants to try"), set add to true. list: an existing list when one fits, else a new name in their words, in sentence case. title: the entry's name (the place's name for a place, the restaurant or dish for food). place: where it is, if known. note: one short sentence worth remembering. photos: "pictures" keeps its photos and stills from its videos (the default), "all" also keeps the videos (only when they ask for the video), "none" when they say no photos.
- tags: only the tags they name, word for word in lowercase ("tag it maybe later" adds "maybe later"), and the tags they ask to take off. Never tags of your own. Empty lists when they don't mention tags.
- keep: "hide" when they ask to hide it, "show" when they ask to keep it in the library or unhide it, else "".
- group: change true and a name to put it in one of their groups, change true and an empty name to take it out of its group, else change false.
- show_as: "media" or "content" (text) when they ask to show it differently, else "".
- bin: true when they say to remove, delete or get rid of the post, or that they don't need it any more. It goes to the bin, which they empty themselves.
- rule: make true when the instruction is about a kind of post rather than only this one ("things like this", "from now on", "always", "next time"), or when they ask to add the post to a list they'd keep adding to (places, food, things to buy); then they'd want the same done to similar new posts. condition: which posts, in one short sentence ("posts about a place to travel to"). When the posts they mean are a whole category (any place to visit, any restaurant), list it and set check to "category". When they mean a narrower kind (posts about Claude Code skills, waterfalls in Kerala), leave categories empty and set check to "ai". name: a few words naming the rule, in sentence case.
Then end the answer.`;

// The checklist as actions, in the order they're done (binning last)
function actionsFrom(plan) {
  const out = [];
  const l = plan.list || {};
  if (l.add && l.list) out.push({ type: "list", list: l.list, title: l.title, note: l.note, place: l.place, photos: l.photos });
  if (plan.tags?.add?.length || plan.tags?.remove?.length) out.push({ type: "tag", add: plan.tags.add || [], remove: plan.tags.remove || [] });
  if (plan.keep === "hide" || plan.keep === "show") out.push({ type: plan.keep });
  if (plan.group?.change) out.push({ type: "group", name: plan.group.name || "" });
  if (plan.show_as === "media" || plan.show_as === "content") out.push({ type: "display", as: plan.show_as });
  if (plan.bin) out.push({ type: "bin" });
  return out;
}

// The model's answer as JSON: fenced or not, with anything after the object cut off
function parsePlan(text) {
  if (text && typeof text === "object") return text;
  const t = String(text || "").replace(/^\s*```(json)?|```\s*$/g, "").trim();
  try { return JSON.parse(t); } catch { /* cut to the first whole object */ }
  const start = t.indexOf("{");
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i >= 0 && i < t.length; i++) {
    const c = t[i];
    if (inString) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return JSON.parse(t.slice(start, i + 1));
  }
  return closeCutOff(t.slice(Math.max(0, start)));
}

// An answer cut off by the length limit (the model sometimes pads with blank space instead of ending):
// close what's open and read it, if what was written so far is whole
function closeCutOff(t) {
  const stack = [];
  let inString = false, escaped = false;
  for (const c of t) {
    if (inString) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true;
    else if (c === "{" || c === "[") stack.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") stack.pop();
  }
  if (inString || !stack.length) throw new Error("the AI's answer wasn't readable");
  try {
    return JSON.parse(t.trimEnd().replace(/,$/, "") + stack.reverse().join(""));
  } catch {
    throw new Error("the AI's answer wasn't readable");
  }
}

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

// Modal's address (written by .github/workflows/brain.yml), and a one-time key it checks in R2
async function modal(env) {
  const config = await readJSON(env.MEDIA, "config/modal.json", null);
  if (!config?.url) return null;
  return async (path, body) => {
    const key = hex(crypto.getRandomValues(new Uint8Array(32)));
    await env.MEDIA.put(`auth/modal-call/${key}.json`, "{}");
    const r = await fetch(`${config.url}${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, ...body }),
    });
    if (!r.ok) throw new Error(`Modal answered ${r.status}`);
    return r.json();
  };
}

function messagesFor(about, instruction) {
  return [
    { role: "system", content: SYSTEM },
    { role: "user", content: `${about}\n\nWhat they said: ${instruction}` },
  ];
}

// The plan, checked and tidied, as the page wants it
function answer(plan, how) {
  const actions = cleanActions(Array.isArray(plan.actions) ? plan.actions : actionsFrom(plan));
  const rule = plan.rule?.make && actions.length ? {
    name: String(plan.rule.name || "").slice(0, 80),
    categories: (plan.rule.categories || []).filter((c) => CATEGORIES.includes(c)),
    condition: String(plan.rule.condition || "").slice(0, 300),
    check: plan.rule.check === "category" && plan.rule.categories?.length ? "category" : "ai",
  } : null;
  return json({ understood: actions.length > 0, reply: String(plan.reply || "").slice(0, 400), actions, summary: describe(actions), rule, how });
}

const failed = (message) => json({
  error: /neuron|4006|allocation/i.test(message) ? "The AI's free allowance for today is used up, try again tomorrow" : `The AI couldn't plan that (${message.slice(0, 160)})`,
}, 502);

// Is the plan ready on Modal?
export async function onRequestGet({ request, env }) {
  const call = new URL(request.url).searchParams.get("call") || "";
  if (!/^fc-[A-Za-z0-9]{10,40}$/.test(call)) return json({ error: "Unknown call" }, 400);
  const config = await readJSON(env.MEDIA, "config/modal.json", null);
  if (!config?.url) return json({ error: "Modal isn't set up" }, 500);
  try {
    const r = await fetch(`${config.url}/result?call=${encodeURIComponent(call)}`);
    if (!r.ok) throw new Error(`Modal answered ${r.status}`);
    const res = await r.json();
    if (!res.done) return json({ pending: call });
    if (res.error) return failed(res.error);
    return answer(parsePlan(res.text), "modal");
  } catch (e) {
    return failed(String(e?.message || e));
  }
}

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Send JSON" }, 400); }
  if (body.warm) {
    try {
      const call = await modal(env);
      if (call) await call("/warm", {});
      return json({ ok: !!call });
    } catch (e) {
      return json({ ok: false, error: String(e?.message || e).slice(0, 160) });
    }
  }
  const instruction = String(body.instruction || "").trim().slice(0, 800);
  const post = body.post || {};
  if (!instruction) return json({ error: "Say what to do" }, 400);
  if (!ID.test(String(post.id || ""))) return json({ error: "Unknown post id" }, 400);

  const [lists, groups, tags] = await Promise.all([
    readJSON(env.MEDIA, "data/lists.json", { lists: {} }),
    readJSON(env.MEDIA, "data/groups.json", {}),
    readJSON(env.MEDIA, "data/tags.json", {}),
  ]);
  const listNames = Object.values(lists.lists || {}).map((l) => l.name);
  const groupNames = [...new Set(Object.values(groups))];
  const myTags = [...new Set(Object.values(tags).flatMap((t) => t.add || []))].slice(0, 60);
  const media = post.media || [];
  const about = [
    DOCS.includes(post.platform) ? `Document from ${SOURCES[post.platform]}` : `Post: ${post.platform === "ig" ? "Instagram" : "X"} by ${post.author || "someone"}`,
    post.title && `Title: ${post.title}`,
    post.category && `Category: ${post.category}`,
    post.place && `Place: ${post.place}`,
    post.summary && `Summary: ${post.summary}`,
    post.tags?.length && `Tags: ${post.tags.join(", ")}`,
    `Media: ${media.filter((m) => m.type === "image").length} photos, ${media.filter((m) => m.type === "video").length} videos`,
    post.caption && `Caption: ${String(post.caption).slice(0, 700)}`,
    `Their lists: ${listNames.join(", ") || "none yet"}`,
    `Their groups: ${groupNames.join(", ") || "none yet"}`,
    `Tags they use: ${myTags.join(", ") || "none yet"}`,
  ].filter(Boolean).join("\n");
  const messages = messagesFor(about, instruction);

  // On Modal: answer with the call, the page asks again until it's ready
  let modalError = null;
  try {
    const call = await modal(env);
    if (call) return json({ pending: (await call("/plan", { messages, schema: SCHEMA })).call });
  } catch (e) {
    modalError = String(e?.message || e);
  }

  // Workers AI, when Modal isn't set up or can't be reached
  if (!env.AI) return json({ error: modalError ? `Modal couldn't be reached (${modalError})` : "No AI is set up" }, 502);
  const input = {
    messages,
    response_format: { type: "json_schema", json_schema: { name: "plan", schema: SCHEMA, strict: true } },
    max_completion_tokens: 600, temperature: 0.1,
    chat_template_kwargs: { enable_thinking: false },
  };
  const ask = async (payload) => {
    let res;
    try {
      res = await env.AI.run(MODEL, payload);
    } catch (e) {
      if (!/response_format|json_schema/i.test(String(e?.message || e))) throw e;
      res = await env.AI.run(MODEL, { ...payload, response_format: { type: "json_object" } });
    }
    return parsePlan(res?.choices?.[0]?.message?.content ?? res?.response ?? "");
  };
  let plan;
  try {
    try {
      plan = await ask(input);
      // It named things to do but left the checklist empty: once more
      if (!actionsFrom(plan).length && !(Array.isArray(plan.actions) && plan.actions.length) && plan.parts?.length) {
        plan = await ask({ ...input, temperature: 0.4 });
      }
    } catch (e) {
      if (/neuron|4006|allocation/i.test(String(e?.message || e))) throw e;
      plan = await ask({ ...input, temperature: 0 }); // once more, when the answer wasn't readable
    }
  } catch (e) {
    return failed(String(e?.message || e));
  }
  return answer(plan, modalError ? "workers-ai (Modal couldn't be reached)" : "workers-ai");
}
