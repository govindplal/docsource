// The Memory panel (site/app.js).
//   GET ?q=                       the summary, what's waiting, and what it remembers (or finds for q)
//   POST { add: text }            one memory a line; { again: { text, project, at, until } } puts a forgotten one back,
//                                 or several, with { by } for where they came from
//   POST { edit: id, text }, { forget: id }, { forget_all: true }
//   POST { keep: [ids] }, { wrong: id }   lines of the summary
//   POST { think: true }          think over what's new, a batch: { more } says to ask again

import { edit, forget, forgetAll, judge, page, remember, think } from "../../lib/memory.js";
import { usedUp } from "../../lib/sync-key.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
const tried = async (does) => {
  try { return json((await does()) || { ok: true }); } catch (e) {
    const why = String(e?.message || e).slice(0, 200);
    return json({ error: usedUp(why) ? "The free AI is used up for today, so it thinks about this tomorrow" : why }, 400);
  }
};

export const onRequestGet = ({ request, data: { env } }) => tried(() => page(env, (new URL(request.url).searchParams.get("q") || "").trim().slice(0, 300)));

export async function onRequestPost({ request, data: { env } }) {
  const b = await request.json().catch(() => ({}));
  return tried(() => {
    if (b.add) return remember(env, String(b.add).split("\n").map((l) => l.replace(/^\s*[-*•]\s+/, "")).slice(0, 500), "you");
    if (b.again) return remember(env, [b.again].flat().map((m) => ({ ...m, at: new Date(m.at).toISOString(), until: m.until && new Date(m.until).toISOString() })), String(b.by || "you").slice(0, 40));
    if (b.edit) return edit(env, String(b.edit), b.text);
    if (b.forget) return forget(env, String(b.forget));
    if (b.forget_all) return forgetAll(env);
    if (b.keep) return judge(env, b.keep, true);
    if (b.wrong) return judge(env, [b.wrong], false);
    if (b.think) return think(env);
    throw new Error("Nothing to do");
  });
}
