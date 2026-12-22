// Turns what you tell the AI about a post ("add this to my places to visit, keep the photos and
// remove the post") into a plan of actions, and says whether to do the same to similar posts
// from now on. Nothing changes here: you see the plan and confirm it (act.js does it).

import { cleanActions, describe, readJSON } from "../../lib/actions.js";

const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const CATEGORIES = [
  "AI and Claude", "Coding and dev tools", "Projects to build", "Design and UI", "Video editing and motion",
  "Content and social media", "Jobs and career", "Business and marketing", "Learning and productivity",
  "Money and investing", "Places to visit", "Food and restaurants", "Health and fitness", "Things to buy",
  "Other useful", "Just for fun",
];

const ACTION = {
  type: "object",
  properties: {
    type: { type: "string", enum: ["list", "bin", "tag", "hide", "show", "group", "display"] },
    list: { type: "string" }, title: { type: "string" }, note: { type: "string" }, place: { type: "string" },
    photos: { type: "string", enum: ["pictures", "all", "none"] },
    add: { type: "array", items: { type: "string" } }, remove: { type: "array", items: { type: "string" } },
    name: { type: "string" }, as: { type: "string", enum: ["media", "content", ""] },
  },
  required: ["type", "list", "title", "note", "place", "photos", "add", "remove", "name", "as"],
};
const SCHEMA = {
  type: "object",
  properties: {
    understood: { type: "boolean" },
    reply: { type: "string" },
    actions: { type: "array", items: ACTION },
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
  required: ["understood", "reply", "actions", "rule"],
};

const SYSTEM = `You help one person organise their saved Instagram and X posts in docsource. They tell you what to do with the post they're looking at; you turn it into actions. Actions:
- list: add the post to one of their lists as an entry (lists are things like "Places I want to visit", "Restaurants to try"). Use an existing list when one fits, else name a new one in their words. title: the entry's name (a place's name for places, a dish or restaurant for food); place: where it is, if known; note: one sentence worth remembering; photos: "pictures" keeps the post's photos (and stills from its videos), "all" keeps its videos too, "none" keeps no media.
- bin: remove the post. It goes to the bin, where they empty it themselves. Use for "remove", "delete", "get rid of", "don't need the post".
- tag: add tags (short, lowercase) and/or remove tags.
- hide / show: hide the post from the library, or keep it in the library.
- group: put the post in one of their groups (name), or take it out (empty name).
- display: show the post as "media" or as text ("content").
Only use actions they asked for. Keep list entries' photos when they say keep the photos, pictures or images.
rule: set make to true when the instruction is about a kind of post rather than only this one ("things like this", "from now on", "always", "next time"), or when it sorts the post into a list of places, food or other things they'd collect; then they'd want the same done to similar new posts. Describe which posts in condition (one short sentence, like "posts about a place to travel to"). If one or more of the categories clearly covers those posts, list them in categories and set check to "category"; otherwise leave categories empty and set check to "ai". name: a few words naming the rule.
reply: one short sentence, in plain words, saying what you'll do. If the instruction can't be done with these actions, set understood to false, leave actions empty and say why in reply.`;

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Send JSON" }, 400); }
  const instruction = String(body.instruction || "").trim().slice(0, 800);
  const post = body.post || {};
  if (!instruction) return json({ error: "Say what to do" }, 400);
  if (!/^(x|ig):[\w-]{1,40}$/.test(String(post.id || ""))) return json({ error: "Unknown post id" }, 400);
  if (!env.AI) return json({ error: "The site has no AI binding" }, 500);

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
    `Post: ${post.platform === "ig" ? "Instagram" : "X"} by ${post.author || "someone"}`,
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

  let plan;
  try {
    const input = {
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: `${about}\n\nWhat they said: ${instruction}` },
      ],
      response_format: { type: "json_schema", json_schema: { name: "plan", schema: SCHEMA, strict: true } },
      max_completion_tokens: 900, temperature: 0.1,
      chat_template_kwargs: { enable_thinking: false },
    };
    let res;
    try {
      res = await env.AI.run(MODEL, input);
    } catch (e) {
      if (!/response_format|json_schema/i.test(String(e?.message || e))) throw e;
      res = await env.AI.run(MODEL, { ...input, response_format: { type: "json_object" } });
    }
    const text = res?.choices?.[0]?.message?.content ?? res?.response ?? "";
    plan = typeof text === "string" ? JSON.parse(text.replace(/^\s*```(json)?|```\s*$/g, "").trim()) : text;
  } catch (e) {
    const message = String(e?.message || e);
    return json({ error: /neuron|4006|allocation/i.test(message) ? "The AI's free allowance for today is used up, try again tomorrow" : `The AI couldn't plan that (${message.slice(0, 160)})` }, 502);
  }

  const actions = cleanActions(plan.actions);
  const rule = plan.rule?.make && actions.length ? {
    name: String(plan.rule.name || "").slice(0, 80),
    categories: (plan.rule.categories || []).filter((c) => CATEGORIES.includes(c)),
    condition: String(plan.rule.condition || "").slice(0, 300),
    check: plan.rule.check === "category" && plan.rule.categories?.length ? "category" : "ai",
  } : null;
  return json({
    understood: plan.understood !== false && actions.length > 0,
    reply: String(plan.reply || "").slice(0, 400),
    actions,
    summary: describe(actions),
    rule,
  });
}
