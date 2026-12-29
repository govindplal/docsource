// The chat's way through the site: what's passed on to Modal, what it may use, and starting syncs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { FakeBucket } from "./fakebucket.mjs";
import { FakeD1 } from "./faked1.mjs";
import { onRequestDelete, onRequestGet, onRequestPost } from "../../functions/api/chat.js";
import { onRequest as mcp } from "../../functions/mcp.js";
import { listAgents } from "../../lib/agents.js";
import { describe, isQuestion } from "../../site/chat.js";
import { syncSoon } from "../../lib/github.js";

const O = "https://docsource.example", ID = "11111111-2222-4333-8444-555555555555";
const env = { MEDIA: new FakeBucket({}), DB: new FakeD1(), GITHUB_TOKEN: "t", GITHUB_REPO: "a/b" };
const post = (body) => onRequestPost({ data: { env }, request: new Request(`${O}/api/chat`, { method: "POST", body: JSON.stringify(body) }) });
const calls = [];
let claude = null; // what Claude's side says
globalThis.fetch = async (url, init) => {
  calls.push([url, init.body && JSON.parse(init.body)]);
  if (url.includes("api.github.com")) return new Response(null, { status: 204 });
  if (claude === "down") throw new Error("connection refused");
  return new Response((claude || [{ t: "start" }, { t: "text", v: "Hi" }, { t: "done" }]).map((e) => `${JSON.stringify(e)}\n`).join(""));
};

const FREE = { t: "text", v: "Free" };
env.AI = { async run(model, input) { return input.stream ? new Response('data: {"choices":[{"delta":{"content":"Free"}}]}\n\n').body : {}; } };
const say = async (body) => { const r = await post({ id: ID, ...body }); return (await r.text()).trim().split("\n").map((l) => JSON.parse(l)); };
const kinds = (events) => events.map((e) => (e.t === "text" ? e.v : e.t)).join(" ");
const modal = () => calls.filter(([u]) => u.endsWith("/chat"));
const config = (c) => env.MEDIA.put("config/chat.json", JSON.stringify({ url: "https://chat.modal.example", ready: true, ...c }));

// Claude isn't connected: the free AI, and Claude isn't asked
assert.equal(kinds(await say({ message: "Hi" })), "start Free done");
await config({ ready: false });
assert.equal(kinds(await say({ message: "Hi" })), "start Free done");
assert.equal(modal().length, 0);

// Connected: Claude, with a one-time key only the site could have written
await config();
assert.equal(kinds(await say({ message: " Hi ", about: { id: "x:1", title: "A  thing" } })), "start Hi done");
const [url, sent] = calls.at(-1);
assert.equal(url, "https://chat.modal.example/chat");
assert.deepEqual({ ...sent, key: 0 }, { key: 0, id: ID, message: "Hi", about: { id: "x:1", title: "A thing" }, known: "" });
assert.ok(await env.MEDIA.head(`auth/modal-call/${sent.key}.json`));
assert.equal(kinds(await say({ message: "Hi", with: "docsource" })), "start Free done"); // unless you leave it out
for (const bad of [{ id: ID, message: "  " }, { id: "../x", message: "Hi" }, { id: ID, message: "x".repeat(8001) }]) assert.equal((await post(bad)).status, 400);

// Its limit is reached, even halfway: the free AI from the start, and Claude isn't asked again until it ends
const until = Date.now() + 3600e3;
claude = [{ t: "start" }, { t: "text", v: "Hal" }, { t: "error", kind: "limit", until, over: true }, { t: "done" }];
let said = await say({ message: "Hi" });
assert.equal(kinds(said), "start Hal who start Free done");
assert.deepEqual(said.find((e) => e.t === "who"), { t: "who", v: "docsource", instead: { kind: "limit", until }, until });
assert.deepEqual(env.MEDIA.json(`data/chats/${ID}.json`).messages.at(-1), { by: "docsource", text: "Free", instead: { kind: "limit", until } });
let asked = modal().length;
said = await say({ message: "Hi" });
assert.equal(kinds(said), "who start Free done");
assert.equal(said[0].instead, undefined);
assert.equal(modal().length, asked);
await config({ until: Date.now() - 1 }); // it ended
claude = null;
assert.equal(kinds(await say({ message: "Hi" })), "start Hi done");

// Claude had changed something already: not done all over again
claude = [{ t: "start" }, { t: "error", kind: "limit", until }, { t: "done", changed: true }];
assert.equal(kinds(await say({ message: "Tag these" })), "start error done");

// The token doesn't work any more: remembered. Modal is down or gives nothing: only this time
await config();
claude = [{ t: "start" }, { t: "error", kind: "token", v: "Expired", over: true }];
assert.equal((await say({ message: "Hi" })).find((e) => e.t === "who").instead.kind, "token");
assert.deepEqual([env.MEDIA.json("config/chat.json").ready, env.MEDIA.json("config/chat.json").problem], [false, "Expired"]);
await config();
claude = [{ t: "start" }];
assert.equal(kinds(await say({ message: "Hi" })), "start who start Free done");
claude = "down";
assert.equal(kinds(await say({ message: "Hi" })), "who start Free done");
assert.equal(env.MEDIA.json("config/chat.json").ready, true);
delete env.AI; // nothing to fall back on
assert.equal((await say({ message: "Hi" }))[0].kind, "busy");
claude = null;

// Your chats: listed, opened, deleted
await env.MEDIA.put(`data/chats/${ID}.json`, JSON.stringify({ id: ID, title: "First", updated_at: 5, messages: [{ by: "you", text: "Hi" }] }));
await env.MEDIA.put(`data/chats/${ID}.jsonl`, "{}");
const get = (q = "") => onRequestGet({ data: { env }, request: new Request(`${O}/api/chat${q}`) }).then((x) => x.json());
assert.deepEqual(await get(), { chats: [{ id: ID, title: "First", updated_at: 5 }] });
assert.equal((await get(`?id=${ID}`)).messages.length, 1);
await onRequestDelete({ data: { env }, request: new Request(`${O}/api/chat?id=${ID}`, { method: "DELETE" }) });
assert.deepEqual(await get(), { chats: [] });
assert.equal(await env.MEDIA.head(`data/chats/${ID}.jsonl`), null);

// Its way into the library (pipeline/chat.py let_in) only has the tools it names, and isn't listed as an agent
const conn = "a".repeat(16), secret = "b".repeat(48);
const letIn = (more) => env.MEDIA.put(`auth/agents/${conn}.json`, JSON.stringify({ id: conn, name: "Chat", kind: "chat", scopes: ["read", "write"], tools: ["search", "tag"],
  used_at: Date.now(), access: createHash("sha256").update(secret).digest("hex"), access_until: Date.now() + 1e5, ...more }));
const ask = (method, params) => mcp({ data: { env }, waitUntil() {}, request: new Request(`${O}/mcp`, { method: "POST", headers: { authorization: `Bearer dsk_${conn}_${secret}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }) });
await letIn();
assert.deepEqual((await (await ask("tools/list")).json()).result.tools.map((t) => t.name).sort(), ["search", "tag"]);
assert.match((await (await ask("tools/call", { name: "move_to_bin", arguments: { ids: ["x:1"] } })).json()).error.message, /Unknown tool/);
assert.deepEqual(await listAgents(env), []);
await letIn({ access_until: Date.now() - 1 });
assert.equal((await ask("tools/list")).status, 401);

// Syncs: many documents arriving start one, not many
const started = () => calls.filter(([u]) => u.includes("api.github.com")).length;
assert.equal((await syncSoon(env, 0)).started, true);
assert.equal((await syncSoon(env, 0)).started, false);
assert.equal(started(), 1);
await env.MEDIA.delete("data/sync_asked.json");
await env.MEDIA.put("data/state.json", JSON.stringify({ last_run: { finished_at: Date.now() / 1000 - 600 } }));
assert.match((await syncSoon(env)).reason, /last 30 minutes/); // the clock waits
assert.equal((await syncSoon(env, 0)).started, true); // new documents don't

// In the search box: a question to answer, or something to find
for (const t of ["How many of my saves mention pricing ", "what did i save this week", "list all my kochi restaurants", "how to edit reels?"]) assert.ok(isQuestion(t), t);
for (const t of ["pricing", "biriyani kochi", "how to center a div", "where to eat in kochi", 'what is "rag" thing', "why?", ""]) assert.ok(!isQuestion(t), t);
assert.equal(describe("words=kochi+OR+cochin&exactly=1&source=x"), "with exactly “kochi” or “cochin”, from X");
console.log("chat ok");
