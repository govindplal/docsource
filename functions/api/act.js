// Changes you make to posts, lists, the bin and the AI's rules.
//   op "run"        do a plan to a post (from instruct.js, or the tag editor): { post, actions, rule?, instruction? }
//                   or the same actions to several: { posts, actions }
//   op "connect"    keep, dismiss or follow a connection between two: { a, b, how }
//   op "bin"        move posts to the bin: { ids }
//   op "restore"    take posts out of the bin: { ids }
//   op "empty"      delete everything in the bin (or just { ids }) for good: the sync removes their media
//   op "empty-media"  the same for the pictures and videos of posts kept as text: { ids }. The text stays
//   op "unlist"     remove an entry from a list (its photos go too): { list, entry }
//   op "drop-list"  delete a whole list and its photos: { list }
//   op "rule"       turn a rule on or off: { rule, enabled }; or delete it: { rule, remove: true }
//   op "here"       you're on the site (the rules job waits until you've been away to do older posts)
//   op "settings"   { away_minutes }: how long you're away before rules do older posts (0: never)

import { binMany, cleanRule, oneAtATime, readJSON, restoreMany, run, runMany, writeJSON } from "../../lib/actions.js";
import { connect } from "../../lib/connections.js";
import { ID } from "../../lib/ids.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestPost({ request, data: { env } }) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Send JSON" }, 400); }
  if (body?.op === "here") return act(env, body);
  return oneAtATime(env, () => act(env, body));
}

async function act(env, body) {
  const B = env.MEDIA;
  try {
    switch (body?.op) {
      case "connect": {
        if (![body.a, body.b].every((id) => ID.test(String(id)))) return json({ error: "Send two ids" }, 400);
        return json({ ok: true, changed: { connections: await connect(env, body.a, body.b, body.how) } });
      }
      case "run": {
        if (Array.isArray(body.posts)) {
          const { did, changed } = await runMany(env, body.posts.slice(0, 200), body.actions, "you");
          return json({ ok: true, did, changed });
        }
        const result = await run(env, body.post, body.actions, "you");
        let rule = null;
        if (body.rule) {
          rule = cleanRule({ ...body.rule, make: true }, body.actions, body.instruction, body.post);
          if (rule) {
            const rules = await readJSON(B, "data/rules.json", { rules: [] });
            rules.rules = [...(rules.rules || []), rule];
            await writeJSON(B, "data/rules.json", rules);
            result.changed.rules = rules;
          }
        }
        return json({ ok: true, ...result, rule });
      }
      case "bin": {
        const ids = (body.ids || []).map(String).filter((id) => ID.test(id)).slice(0, 20000);
        if (!ids.length) return json({ error: "Send the ids to move" }, 400);
        return json({ ok: true, changed: await binMany(env, ids) });
      }
      case "restore": {
        const ids = (body.ids || []).map(String).filter((id) => ID.test(id));
        const { bin } = await restoreMany(env, ids);
        return json({ ok: true, changed: { bin } });
      }
      case "empty": {
        const bin = await readJSON(B, "data/bin.json", { ids: {} });
        const ids = Array.isArray(body.ids) ? body.ids.map(String).filter((id) => bin.ids[id]) : Object.keys(bin.ids);
        const deleted = await readJSON(B, "data/deleted.json", {});
        const all = [...new Set([...(deleted.ids || []), ...ids])];
        await writeJSON(B, "data/deleted.json", { ...deleted, ids: all, updated_at: Date.now() });
        for (const id of ids) delete bin.ids[id];
        await writeJSON(B, "data/bin.json", bin);
        return json({ ok: true, deleted: ids.length, changed: { bin } });
      }
      case "empty-media": {
        // Not pictures you uploaded: there's no other copy of those
        const ids = (body.ids || []).map(String).filter((id) => ID.test(id) && !id.startsWith("up:")).slice(0, 20000);
        if (!ids.length) return json({ error: "Send the ids" }, 400);
        const deleted = await readJSON(B, "data/deleted.json", {});
        await writeJSON(B, "data/deleted.json", { ...deleted, media: [...new Set([...(deleted.media || []), ...ids])], updated_at: Date.now() });
        return json({ ok: true, deleted: ids.length });
      }
      case "unlist":
      case "drop-list": {
        const lists = await readJSON(B, "data/lists.json", { lists: {} });
        const list = lists.lists?.[body.list];
        if (!list) return json({ error: "No such list" }, 404);
        const gone = body.op === "drop-list" ? list.entries : list.entries.filter((e) => e.id === body.entry);
        if (body.op === "drop-list") delete lists.lists[body.list];
        else list.entries = list.entries.filter((e) => e.id !== body.entry);
        const keys = gone.flatMap((e) => (e.photos || []).map((p) => p.key));
        for (let i = 0; i < keys.length; i += 100) await B.delete(keys.slice(i, i + 100));
        await writeJSON(B, "data/lists.json", lists);
        return json({ ok: true, changed: { lists } });
      }
      case "here": {
        // You're using the site: rules wait to do older posts until you've been away a while
        await writeJSON(B, "data/presence.json", { at: Date.now() });
        return json({ ok: true });
      }
      case "settings": {
        const settings = await readJSON(B, "data/settings.json", {});
        const away = Number(body.away_minutes);
        if (Number.isFinite(away) && away >= 0 && away <= 7 * 24 * 60) settings.away_minutes = Math.round(away);
        await writeJSON(B, "data/settings.json", settings);
        return json({ ok: true, changed: { settings } });
      }
      case "rule": {
        const rules = await readJSON(B, "data/rules.json", { rules: [] });
        if (body.remove) rules.rules = (rules.rules || []).filter((r) => r.id !== body.rule);
        else for (const r of rules.rules || []) if (r.id === body.rule) r.enabled = !!body.enabled;
        await writeJSON(B, "data/rules.json", rules);
        return json({ ok: true, changed: { rules } });
      }
      default:
        return json({ error: "Unknown op" }, 400);
    }
  } catch (e) {
    return json({ error: String(e?.message || e).slice(0, 300) }, 400);
  }
}
