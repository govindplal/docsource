import assert from "node:assert/strict";
import { FakeBucket } from "./fakebucket.mjs";
import { run, cleanActions, describe, cleanRule } from "../../lib/actions.js";
import { onRequestPost as act } from "../../functions/api/act.js";
import { onRequestPost as deletePosts } from "../../functions/api/delete.js";
import { onRequestPost as override } from "../../functions/api/override.js";

const post = { id: "ig:abc", platform: "ig", tags: ["Waterfall", "trek"], title: "Athirappilly falls", place: "Thrissur, Kerala", summary: "Big waterfall",
  media: [{ type: "image", key: "media/ig/abc/0.jpg" }, { type: "video", key: "media/ig/abc/1.mp4", poster: "media/ig/abc/1.jpg" }] };
const B = new FakeBucket({ "media/ig/abc/0.jpg": "IMG0", "media/ig/abc/1.mp4": "VID", "media/ig/abc/1.jpg": "POSTER",
  "media/ig/abc/frames/1_3.2.jpg": "F1", "media/ig/abc/frames/1_8.0.jpg": "F2" });
const env = { MEDIA: B };

// Bin goes last; junk dropped
const acts = cleanActions([{ type: "bin" }, { type: "nope" }, { type: "list", list: "Places I want to visit", photos: "pictures" }, { type: "tag", add: ["Kerala", " Trek "], remove: [] }]);
assert.deepEqual(acts.map((a) => a.type), ["list", "tag", "bin"]);
assert.equal(acts[1].add.join(), "kerala,trek");
console.log("plan:", describe(acts));

const r = await run(env, post, acts, "you");
const lists = B.json("data/lists.json").lists;
const list = Object.values(lists)[0];
assert.equal(list.name, "Places I want to visit");
assert.equal(list.entries.length, 1);
const e = list.entries[0];
assert.equal(e.title, "Thrissur, Kerala");
assert.equal(e.photos.length, 3); // the photo and the video's two stills, not the video itself
assert.equal(B.files.get(e.photos[0].key), "IMG0");
assert.equal(B.files.get(e.photos[2].key), "F2");
assert.ok(B.json("data/bin.json").ids["ig:abc"]);
assert.deepEqual(B.json("data/tags.json")["ig:abc"].add, ["kerala"]); // "trek" is already one of its tags
const ev = B.json("data/activity.json").events;
assert.equal(ev.length, 1);
assert.equal(ev[0].list, "Places I want to visit");
assert.equal(ev[0].entry, "Thrissur, Kerala");
assert.equal(ev[0].bin, true);
console.log("did:", r.did);

// Again: updates the one entry, doesn't add a second
await run(env, post, [{ type: "list", list: "places i want to visit", title: "Athirappilly", photos: "none" }], "rule:x");
assert.equal(Object.values(B.json("data/lists.json").lists)[0].entries.length, 1);
assert.equal(Object.values(B.json("data/lists.json").lists)[0].entries[0].title, "Athirappilly");

// Removing an AI tag remembers it; adding it back undoes that
await run(env, post, [{ type: "tag", add: [], remove: ["waterfall"] }]);
assert.deepEqual(B.json("data/tags.json")["ig:abc"].hide, ["waterfall"]);
await run(env, post, [{ type: "tag", add: ["waterfall"], remove: ["trek"] }]);
assert.deepEqual(B.json("data/tags.json")["ig:abc"], { add: ["kerala"], hide: ["trek"] });

// Bad ids refused
await assert.rejects(run(env, { id: "../x" }, acts));

// Rules: a rule only from a real plan
assert.equal(cleanRule({ make: true, categories: [], condition: "" }, acts, "x", post), null);
const rule = cleanRule({ make: true, name: "Places", categories: ["Places to visit"], condition: "travel spots", check: "category" }, acts, "add to my places", post);
assert.equal(rule.actions[0].title, ""); // the entry's title comes from each new post
assert.equal(rule.check, "category");
assert.equal(rule.example.title, "Athirappilly falls"); // the post it came from, to compare others with

// act.js: restore, empty, rule toggles, unlist
const call = async (body) => (await act({ request: new Request("https://x/api/act", { method: "POST", body: JSON.stringify(body) }), data: { env } })).json();
let res = await call({ op: "run", post: { ...post, id: "x:1" }, actions: [{ type: "bin" }], rule: { name: "r", categories: ["Just for fun"], condition: "", check: "category" }, instruction: "bin memes" });
assert.ok(res.ok && res.rule);
assert.equal(B.json("data/rules.json").rules.length, 1);
res = await call({ op: "bin", ids: ["x:2", "x:3"] });
assert.ok(B.json("data/bin.json").ids["x:3"] && res.changed.activity.events.at(-1).title === "2 posts");
res = await call({ op: "restore", ids: ["x:1", "x:2", "x:3"] });
assert.ok(!B.json("data/bin.json").ids["x:1"]);
res = await call({ op: "empty" });
assert.equal(res.deleted, 1);
assert.deepEqual(B.json("data/deleted.json").ids, ["ig:abc"]);
assert.deepEqual(B.json("data/bin.json").ids, {});
// Only the media of posts kept as text, never pictures you uploaded. Deleting posts later doesn't forget it
res = await call({ op: "empty-media", ids: ["ig:t1", "up:mine", "../x"] });
assert.equal(res.deleted, 1);
res = await call({ op: "bin", ids: ["x:9"] });
await call({ op: "empty" });
await deletePosts({ request: new Request("https://x/api/delete", { method: "POST", body: JSON.stringify({ ids: ["x:10"] }) }), data: { env } });
assert.deepEqual([B.json("data/deleted.json").ids, B.json("data/deleted.json").media], [["ig:abc", "x:9", "x:10"], ["ig:t1"]]);
assert.ok((await call({ op: "empty-media", ids: ["up:mine"] })).error);
// Many posts shown as media again at once
await override({ request: new Request("https://x/api/override", { method: "POST", body: JSON.stringify({ ids: ["ig:a1", "ig:a2"], display: "media" }) }), data: { env } });
assert.deepEqual(B.json("data/overrides.json"), { "ig:a1": "media", "ig:a2": "media" });
res = await call({ op: "rule", rule: B.json("data/rules.json").rules[0].id, enabled: false });
assert.equal(B.json("data/rules.json").rules[0].enabled, false);
const [lid, l] = Object.entries(B.json("data/lists.json").lists)[0];
const keys = l.entries[0].photos?.map((p) => p.key) || [];
res = await call({ op: "unlist", list: lid, entry: l.entries[0].id });
assert.equal(Object.values(B.json("data/lists.json").lists)[0].entries.length, 0);
for (const k of keys) assert.ok(!B.files.has(k));
res = await call({ op: "here" });
assert.ok(B.json("data/presence.json").at > 0);
res = await call({ op: "settings", away_minutes: 60 });
assert.equal(B.json("data/settings.json").away_minutes, 60);
res = await call({ op: "settings", away_minutes: -5 });
assert.equal(B.json("data/settings.json").away_minutes, 60);
res = await call({ op: "rule", rule: B.json("data/rules.json").rules[0].id, remove: true });
assert.equal(B.json("data/rules.json").rules.length, 0);
console.log("all actions tests passed");
