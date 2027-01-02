import assert from "node:assert/strict";
import { FakeBucket } from "./fakebucket.mjs";
import { onRequestPost } from "../../functions/api/instruct.js";
const plan = { understood: true, reply: "I'll add it to your places and bin the post", actions: [
  { type: "list", list: "Places I want to visit", title: "Athirappilly Falls", note: "", place: "Thrissur", photos: "pictures", add: [], remove: [], name: "", as: "" },
  { type: "bin", list: "", title: "", note: "", place: "", photos: "none", add: [], remove: [], name: "", as: "" },
  { type: "explode" }], rule: { make: true, name: "Places to visit", categories: ["Places to visit", "Made up"], condition: "travel spots", check: "category" } };
let seen;
const env = { MEDIA: new FakeBucket({ "data/lists.json": { lists: { a: { name: "Places I want to visit", entries: [] } } } }),
  AI: { run: async (m, input) => { seen = input; if (input.response_format.type === "json_schema") throw new Error("json_schema not supported"); return { response: "```json\n" + JSON.stringify(plan) + "\n```" }; } } };
const req = (body) => new Request("https://x/api/instruct", { method: "POST", body: JSON.stringify(body) });
const r = await (await onRequestPost({ request: req({ instruction: "add to places and remove", post: { id: "ig:abc", title: "Falls", media: [{ type: "image", key: "k" }] } }), data: { env } })).json();
assert.equal(r.understood, true);
assert.deepEqual(r.actions.map((a) => a.type), ["list", "bin"]);
assert.deepEqual(r.rule.categories, ["Places to visit"]);
assert.match(seen.messages[1].content, /Their lists: Places I want to visit/);
assert.equal(seen.response_format.type, "json_object"); // fell back
const bad = await onRequestPost({ request: req({ instruction: "", post: { id: "ig:abc" } }), data: { env } });
assert.equal(bad.status, 400);
const used = await (await onRequestPost({ request: req({ instruction: "x", post: { id: "ig:abc" } }), data: { env: { ...env, AI: { run: async () => { throw new Error("4006: daily free allocation") } } } } })).json();
assert.match(used.error, /free use is used up/);
console.log("instruct tests passed:", r.summary);

// The checklist format, with junk after the object, and a retry after an unreadable answer
const checklist = { understood: true, reply: "ok", list: { add: true, list: "Restaurants to try", title: "Kayees", note: "", place: "Mattancherry", photos: "pictures" },
  tags: { add: ["must try"], remove: [] }, keep: "", group: { change: false, name: "" }, show_as: "", bin: true,
  rule: { make: false, name: "", categories: [], condition: "", check: "ai" } };
let calls = 0;
const env2 = { MEDIA: env.MEDIA, AI: { run: async () => (++calls === 1 ? { response: '{"understood": true, "reply": "x" "broken' } : { response: JSON.stringify(checklist) + "\n\nHope that helps!" }) } };
const r2 = await (await onRequestPost({ request: req({ instruction: "tag it must try, add to restaurants to try, remove it", post: { id: "ig:abc" } }), data: { env: env2 } })).json();
assert.equal(calls, 2);
assert.deepEqual(r2.actions.map((a) => a.type), ["list", "tag", "bin"]);
assert.equal(r2.rule, null);
console.log("checklist plan:", r2.summary);

// Cut off while padding with blank space: still read
const padded = JSON.stringify(checklist, null, 2).replace(/\n}$/, "") + "\n" + " \n".repeat(300);
const env3 = { MEDIA: env.MEDIA, AI: { run: async () => ({ response: padded }) } };
const r3 = await (await onRequestPost({ request: req({ instruction: "x", post: { id: "ig:abc" } }), data: { env: env3 } })).json();
assert.deepEqual(r3.actions.map((a) => a.type), ["list", "tag", "bin"]);
console.log("cut-off answer read:", r3.summary);

// A part it listed but did nothing about ("tag it" with no tags) is asked again, and the most complete answer wins
{
  const temps = [], left = { ...checklist, parts: ["tag it must try", "remove it"], tags: { add: [], remove: [] } };
  const answers = [left, { ...left, bin: false }, "not json"];
  const AI = { run: async (_, input) => { temps.push(input.temperature); const a = answers[temps.length - 1]; return { response: typeof a === "string" ? a : JSON.stringify(a) }; } };
  const ask = async () => (await onRequestPost({ request: req({ instruction: "tag it must try and remove it", post: { id: "ig:abc" } }), data: { env: { MEDIA: env.MEDIA, AI } } })).json();
  assert.deepEqual((await ask()).actions.map((a) => a.type), ["list", "bin"]);
  assert.deepEqual(temps, [0.1, 0.5, 0.8]);
  temps.length = 0; answers[1] = { ...left, tags: { add: ["must try"], remove: [] } };
  assert.deepEqual((await ask()).actions.map((a) => a.type), ["list", "tag", "bin"]);
  assert.equal(temps.length, 2);
  answers.fill("not json"); temps.length = 0;
  assert.match((await ask()).error, /couldn't be planned/);
}
