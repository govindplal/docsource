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
const r = await (await onRequestPost({ request: req({ instruction: "add to places and remove", post: { id: "ig:abc", title: "Falls", media: [{ type: "image", key: "k" }] } }), env })).json();
assert.equal(r.understood, true);
assert.deepEqual(r.actions.map((a) => a.type), ["list", "bin"]);
assert.deepEqual(r.rule.categories, ["Places to visit"]);
assert.match(seen.messages[1].content, /Their lists: Places I want to visit/);
assert.equal(seen.response_format.type, "json_object"); // fell back
const bad = await onRequestPost({ request: req({ instruction: "", post: { id: "ig:abc" } }), env });
assert.equal(bad.status, 400);
const used = await (await onRequestPost({ request: req({ instruction: "x", post: { id: "ig:abc" } }), env: { ...env, AI: { run: async () => { throw new Error("4006: daily free allocation") } } } })).json();
assert.match(used.error, /allowance/);
console.log("instruct tests passed:", r.summary);
