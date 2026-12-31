// What can be done to a post, by you on the site or by a rule the AI learned, in one place.
// The site (functions/api/act.js) and the sync (functions/api/search-sync.js, op "apply") both
// run these, so a rule does exactly what you saw when you confirmed it.
//
// R2 files (all small JSON):
//   data/tags.json      id → { add: [your tags], hide: [AI tags you removed] }
//   data/bin.json       { ids: { id: { at, by } } }  posts waiting to be deleted
//   data/lists.json     { lists: { listId: { name, created, entries: [...] } } }
//   data/rules.json     { rules: [...] }   what the AI learned from your instructions
//   data/deleted.json  { ids, media }  deleted for good: whole posts, and posts kept as text that lost only their media
//   data/activity.json  { events: [...] }  what was done, newest last (kept to 500)
//   data/keep.json, data/groups.json, data/overrides.json   as before
// Photos kept with a list entry are copied to media/lists/<list>/<entry>/, so deleting the post
// they came from doesn't take them with it.

import { ID } from "./ids.js";

export const ACTION_TYPES = ["list", "bin", "tag", "hide", "show", "group", "display"];
const PHOTOS = ["pictures", "all", "none"];

export async function readJSON(bucket, key, fallback) {
  const obj = await bucket.get(key);
  if (!obj) return fallback;
  try { return await obj.json(); } catch { return fallback; }
}

export async function writeJSON(bucket, key, data) {
  await bucket.put(key, JSON.stringify(data), { httpMetadata: { contentType: "application/json" } });
}

// One change at a time: the files are read, changed and written back, so two changes at once (an agent
// calling several tools together) would lose one. Waits its turn for a few seconds, then goes ahead
const LOCK = "data/lock.json";
export async function oneAtATime(env, change, later = null) {
  let mine = false;
  for (let i = 0; i < 40 && !mine; i++) {
    mine = !!(await env.MEDIA.put(LOCK, "{}", { onlyIf: new Headers({ "if-none-match": "*" }) }).catch(() => null));
    if (mine) break;
    const held = await env.MEDIA.head(LOCK).catch(() => null);
    if (held && Date.now() - new Date(held.uploaded).getTime() > 15e3) await env.MEDIA.delete(LOCK); // left behind
    else await new Promise((r) => setTimeout(r, 100 + Math.random() * 150));
  }
  try { return await change(); } finally {
    const release = mine && env.MEDIA.delete(LOCK);
    if (release && later) later(release); else await release;
  }
}

// Move many posts to the bin at once, or take them back out
export async function binMany(env, ids, by = "you", title = "") {
  const move = async () => {
    const bin = await readJSON(env.MEDIA, "data/bin.json", { ids: {} });
    bin.ids ||= {};
    for (const id of ids) bin.ids[id] = { at: Date.now(), by };
    await writeJSON(env.MEDIA, "data/bin.json", bin);
    return bin;
  };
  const [bin, activity] = await Promise.all([move(),
    logActivity(env, { by, post: ids[0], bin: true, title: ids.length > 1 ? `${ids.length} posts` : title, did: "moved to the bin" })]);
  return { bin, activity };
}
export async function restoreMany(env, ids) {
  const bin = await readJSON(env.MEDIA, "data/bin.json", { ids: {} });
  bin.ids ||= {};
  const back = ids.filter((id) => bin.ids[id]);
  for (const id of back) delete bin.ids[id];
  if (back.length) await writeJSON(env.MEDIA, "data/bin.json", bin);
  return { bin, back };
}
export async function logActivity(env, ...events) {
  const activity = await readJSON(env.MEDIA, "data/activity.json", { events: [] });
  activity.events = [...(activity.events || []), ...events.map((e) => ({ id: newId(), at: Date.now(), ...e }))].slice(-500);
  await writeJSON(env.MEDIA, "data/activity.json", activity);
  return activity;
}

const clean = (s, n = 120) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const tagName = (s) => clean(s, 40).toLowerCase();
export const slug = (s) => clean(s, 60).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "list";
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// Actions as the AI or the page sent them, checked and tidied; unknown ones are dropped
export function cleanActions(actions) {
  const out = [];
  for (const a of Array.isArray(actions) ? actions : []) {
    const type = String(a?.type || "");
    if (!ACTION_TYPES.includes(type)) continue;
    if (type === "list") {
      const list = clean(a.list, 60);
      if (!list) continue;
      out.push({ type, list, title: clean(a.title, 120), note: clean(a.note, 600), place: clean(a.place, 120),
        photos: PHOTOS.includes(a.photos) ? a.photos : "pictures" });
    } else if (type === "tag") {
      const add = [...new Set((a.add || []).map(tagName).filter(Boolean))].slice(0, 12);
      const remove = [...new Set((a.remove || []).map(tagName).filter(Boolean))].slice(0, 12);
      if (add.length || remove.length) out.push({ type, add, remove });
    } else if (type === "group") {
      out.push({ type, name: clean(a.name, 60) || null });
    } else if (type === "display") {
      if (a.as === "media" || a.as === "content") out.push({ type, as: a.as });
    } else {
      out.push({ type });
    }
  }
  // Binning goes last, after anything that copies from the post
  return out.sort((x, y) => (x.type === "bin") - (y.type === "bin"));
}

// One line saying what the actions do, for the plan you confirm and the activity log
export function describe(actions) {
  return actions.map((a) => {
    switch (a.type) {
      case "list": return `add to “${a.list}”${a.photos === "none" ? "" : a.photos === "all" ? " with its photos and videos" : " with its photos"}`;
      case "bin": return "move the post to the bin";
      case "tag": return [a.add.length && `tag it ${a.add.map((t) => `“${t}”`).join(", ")}`,
        a.remove.length && `remove the tag${a.remove.length > 1 ? "s" : ""} ${a.remove.map((t) => `“${t}”`).join(", ")}`].filter(Boolean).join(" and ");
      case "hide": return "hide it";
      case "show": return "keep it in the library";
      case "group": return a.name ? `put it in the group “${a.name}”` : "take it out of its group";
      case "display": return `show it as ${a.as === "media" ? "media" : "text"}`;
      default: return "";
    }
  }).filter(Boolean).join(", ");
}

// The same once it's done, for the activity log
const did = (a) => describe([a]).replace(/^tag it/, "tagged").replace(/\bremove the tag/, "removed the tag").replace(/^hide it/, "hidden")
  .replace(/^keep it/, "kept").replace(/^put it/, "put").replace(/^take it/, "taken").replace(/^show it/, "shown");

// The post, as much as actions need of it: { id, platform, title, place, summary, tags (its AI tags), media: [{type, key, thumb, poster}] }
function photoSources(post, which, frames) {
  const out = [];
  (post.media || []).forEach((m, i) => {
    if (!m?.key) return;
    if (m.type === "video") {
      if (which === "all") out.push(m.key);
      const own = frames.filter((k) => k.includes(`/frames/${i}_`));
      if (own.length) out.push(...own.slice(0, 8));
      else if (m.poster || m.thumb) out.push(m.poster || m.thumb);
    } else {
      out.push(m.key);
    }
  });
  return [...new Set(out)].slice(0, 24);
}

// The same actions to many posts: the files are read once and written once
export async function runMany(env, posts, actions, by = "you") {
  const changed = {};
  const did = [];
  for (const post of posts) did.push((await run(env, post, actions, by, changed)).did);
  await save(env, changed);
  return { did, changed: named(changed) };
}
// data/tags.json → tags: what the site calls each file
const named = (changed) => Object.fromEntries(Object.entries(changed).map(([k, v]) => [k.slice(5, -5), v]));
const save = (env, changed) => Promise.all(Object.entries(changed).map(async ([key, data]) => writeJSON(env.MEDIA, key, await data)));

// Do the actions to one post. `by` is "you", "rule:<id>" or "agent:<name>". Returns what changed
export async function run(env, post, actions, by = "you", shared = null) {
  const B = env.MEDIA;
  const id = String(post?.id || "");
  if (!ID.test(id)) throw new Error("Unknown post id");
  const done = [];
  const changed = shared || {}; // file → its contents (or the promise of them, while they load)
  const note = {}; // for the activity log: the list entry made, and whether the post was binned
  const load = async (key, fallback) => (changed[key] = await (changed[key] ?? readJSON(B, key, fallback)));
  const acts = cleanActions(actions);
  if (acts.length) changed["data/activity.json"] ??= readJSON(B, "data/activity.json", { events: [] }); // read alongside the rest

  for (const a of acts) {
    if (a.type === "list") {
      const lists = await load("data/lists.json", { lists: {} });
      lists.lists ||= {};
      let listId = Object.keys(lists.lists).find((k) => lists.lists[k].name.toLowerCase() === a.list.toLowerCase());
      if (!listId) {
        listId = slug(a.list);
        while (lists.lists[listId]) listId += "-2";
        lists.lists[listId] = { name: a.list, created: Date.now(), entries: [] };
      }
      const list = lists.lists[listId];
      // One entry per post: doing it again updates it
      let entry = list.entries.find((e) => e.from === id);
      if (!entry) {
        entry = { id: newId(), from: id, at: Date.now(), by };
        list.entries.push(entry);
      }
      entry.title = a.title || post.place || post.title || entry.title || "Untitled";
      entry.place = a.place || post.place || entry.place || "";
      entry.note = a.note || post.summary || entry.note || "";
      if (post.url) entry.url = clean(post.url, 300);
      if (a.photos !== "none") {
        const [platform, postId] = id.split(":");
        const frames = (await B.list({ prefix: `media/${platform}/${postId}/frames/`, limit: 100 })).objects.map((o) => o.key);
        const photos = [];
        let n = 0;
        for (const src of photoSources(post, a.photos, frames)) {
          const obj = await B.get(src);
          if (!obj) continue;
          const ext = (src.split(".").pop() || "jpg").toLowerCase();
          const key = `media/lists/${listId}/${entry.id}/${n++}.${ext}`;
          const opts = { httpMetadata: obj.httpMetadata };
          try {
            await B.put(key, obj.body, opts);
          } catch {
            // A stream R2 can't size: copy it through memory instead
            const again = await B.get(src);
            if (again) await B.put(key, await again.arrayBuffer(), opts);
          }
          photos.push({ key, video: ext === "mp4" });
        }
        if (photos.length) entry.photos = photos;
      }
      note.list = list.name;
      note.entry = entry.title;
      done.push(`added to “${list.name}”${entry.photos?.length ? ` with ${entry.photos.length} photo${entry.photos.length > 1 ? "s" : ""}` : ""}`);
    } else if (a.type === "bin") {
      const bin = await load("data/bin.json", { ids: {} });
      bin.ids ||= {};
      bin.ids[id] = { at: Date.now(), by };
      note.bin = true;
      done.push("moved to the bin");
    } else if (a.type === "tag") {
      const tags = await load("data/tags.json", {});
      const t = (tags[id] ||= { add: [], hide: [] });
      const ai = new Set((post.tags || []).map((x) => String(x).toLowerCase()));
      t.add = [...new Set([...(t.add || []).filter((x) => !a.remove.includes(x)), ...a.add.filter((x) => !ai.has(x))])];
      t.hide = [...new Set([...(t.hide || []).filter((x) => !a.add.includes(x)), ...a.remove.filter((x) => ai.has(x))])];
      if (!t.add.length && !t.hide.length) delete tags[id];
      done.push(did(a));
    } else if (a.type === "hide" || a.type === "show") {
      const keep = await load("data/keep.json", {});
      keep[id] = a.type === "show";
      done.push(a.type === "show" ? "kept in the library" : "hidden");
    } else if (a.type === "group") {
      const groups = await load("data/groups.json", {});
      if (a.name) groups[id] = a.name; else delete groups[id];
      done.push(did(a));
    } else if (a.type === "display") {
      const overrides = await load("data/overrides.json", {});
      overrides[id] = a.as;
      done.push(did(a));
    }
  }

  if (done.length) {
    const activity = await load("data/activity.json", { events: [] });
    activity.events = [...(activity.events || []), {
      id: newId(), at: Date.now(), by, post: id, title: clean(post.title || post.place, 120), did: done.join(", "), ...note,
    }].slice(-500);
  }
  if (shared) return { did: done.join(", ") };
  await save(env, changed);
  return { did: done.join(", "), changed: named(changed) };
}

// A rule the AI learned: when a new post matches, do the same actions to it
export function cleanRule(rule, actions, instruction, post) {
  if (!rule?.make) return null;
  const categories = (rule.categories || []).map((c) => clean(c, 60)).filter(Boolean).slice(0, 6);
  const condition = clean(rule.condition, 300);
  if (!categories.length && !condition) return null;
  const acts = cleanActions(actions).map((a) => (a.type === "list" ? { ...a, title: "", note: "", place: "" } : a));
  if (!acts.length) return null;
  return {
    id: newId(), name: clean(rule.name, 80) || condition || categories.join(", "), categories, condition,
    check: rule.check === "ai" || !categories.length ? "ai" : "category",
    actions: acts, instruction: clean(instruction, 500), from: post.id, created_at: Date.now(), enabled: true,
    // The post it was learned from: other posts are checked against it ("the same kind of post?")
    example: { title: clean(post.title, 200), category: clean(post.category, 60), place: clean(post.place, 120),
      summary: clean(post.summary, 400), tags: (post.tags || []).slice(0, 10).map((t) => clean(t, 40)), caption: clean(post.caption, 500) },
  };
}
