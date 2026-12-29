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
assert.match(used.error, /allowance/);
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

// On Modal: the plan starts, the page asks until it's ready
{
  const { onRequestGet } = await import("../../functions/api/instruct.js");
  const bucket = new FakeBucket({ "config/modal.json": { url: "https://me--docsource-brain-web.modal.run" } });
  const sent = [];
  let polls = 0;
  globalThis.fetch = async (url, opts = {}) => {
    sent.push({ url: String(url), body: opts.body ? JSON.parse(opts.body) : null });
    if (String(url).endsWith("/plan")) return Response.json({ call: "fc-01ABCDEFGHJKMNPQRSTVWXYZ00" });
    if (String(url).endsWith("/warm")) return Response.json({ ok: true });
    if (String(url).includes("/result")) return Response.json(++polls < 2 ? { done: false } : { done: true, text: JSON.stringify(checklist) });
    throw new Error("unexpected " + url);
  };
  const envM = { MEDIA: bucket, AI: { run: async () => { throw new Error("Workers AI shouldn't be used"); } } };
  const start = await (await onRequestPost({ request: req({ instruction: "add to restaurants, tag must try, remove", post: { id: "ig:abc" } }), data: { env: envM } })).json();
  assert.equal(start.pending, "fc-01ABCDEFGHJKMNPQRSTVWXYZ00");
  const planCall = sent.find((s) => s.url.endsWith("/plan"));
  assert.match(planCall.body.key, /^[a-f0-9]{64}$/);
  assert.ok(bucket.files.has(`auth/modal-call/${planCall.body.key}.json`)); // the key Modal checks (and deletes)
  assert.equal(planCall.body.messages[0].role, "system");
  assert.ok(planCall.body.schema.properties.parts);
  const poll = (call) => onRequestGet({ request: new Request(`https://x/api/instruct?call=${call}`), data: { env: envM } }).then((r) => r.json());
  assert.deepEqual(await poll(start.pending), { pending: start.pending });
  const done = await poll(start.pending);
  assert.deepEqual(done.actions.map((a) => a.type), ["list", "tag", "bin"]);
  assert.equal(done.how, "modal");
  assert.equal((await poll("not-a-call")).error, "Unknown call");
  const warm = await (await onRequestPost({ request: req({ warm: true }), data: { env: envM } })).json();
  assert.equal(warm.ok, true);
  // Modal down: Workers AI plans instead
  globalThis.fetch = async () => new Response("down", { status: 503 });
  const fallback = await (await onRequestPost({ request: req({ instruction: "x", post: { id: "ig:abc" } }), data: { env: { MEDIA: bucket, AI: { run: async () => ({ response: JSON.stringify(checklist) }) } } } })).json();
  assert.match(fallback.how, /workers-ai/);
  assert.equal(fallback.actions.length, 3);
  console.log("Modal planning tests passed");
}
