// The chat's way through the site: what's passed on to Modal, what it may use, and starting syncs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { FakeBucket } from "./fakebucket.mjs";
import { FakeD1 } from "./faked1.mjs";
import { onRequestDelete, onRequestGet, onRequestPost } from "../../functions/api/chat.js";
import { onRequest as mcp } from "../../functions/mcp.js";
import { listAgents } from "../../lib/agents.js";
import { syncSoon } from "../../lib/github.js";

const O = "https://docsource.example", ID = "11111111-2222-4333-8444-555555555555";
const env = { MEDIA: new FakeBucket({}), DB: new FakeD1(), GITHUB_TOKEN: "t", GITHUB_REPO: "a/b" };
const post = (body) => onRequestPost({ env, request: new Request(`${O}/api/chat`, { method: "POST", body: JSON.stringify({ with: "claude", ...body }) }) });
const calls = [];
globalThis.fetch = async (url, init) => {
  calls.push([url, init.body && JSON.parse(init.body)]);
  if (url.includes("api.github.com")) return new Response(null, { status: 204 });
  return new Response('{"t":"start"}\n{"t":"text","v":"Hi"}\n');
};

// Not set up yet
assert.equal((await post({ id: ID, message: "Hi" })).status, 409);
await env.MEDIA.put("config/chat.json", JSON.stringify({ url: "https://chat.modal.example", ready: true }));

// Passed on, with a one-time key only the site could have written
let r = await post({ id: ID, message: " Hi ", about: { id: "x:1", title: "A  thing" } });
assert.equal(await r.text(), '{"t":"start"}\n{"t":"text","v":"Hi"}\n');
const [url, sent] = calls.at(-1);
assert.equal(url, "https://chat.modal.example/chat");
assert.deepEqual({ ...sent, key: 0 }, { key: 0, id: ID, message: "Hi", about: { id: "x:1", title: "A thing" } });
assert.ok(await env.MEDIA.head(`auth/modal-call/${sent.key}.json`));
for (const bad of [{ id: ID, message: "  " }, { id: "../x", message: "Hi" }, { id: ID, message: "x".repeat(8001) }]) assert.equal((await post(bad)).status, 400);

// Your chats: listed, opened, deleted
await env.MEDIA.put(`data/chats/${ID}.json`, JSON.stringify({ id: ID, title: "First", updated_at: 5, messages: [{ by: "you", text: "Hi" }] }));
await env.MEDIA.put(`data/chats/${ID}.jsonl`, "{}");
const get = (q = "") => onRequestGet({ env, request: new Request(`${O}/api/chat${q}`) }).then((x) => x.json());
assert.deepEqual(await get(), { chats: [{ id: ID, title: "First", updated_at: 5 }] });
assert.equal((await get(`?id=${ID}`)).messages.length, 1);
await onRequestDelete({ env, request: new Request(`${O}/api/chat?id=${ID}`, { method: "DELETE" }) });
assert.deepEqual(await get(), { chats: [] });
assert.equal(await env.MEDIA.head(`data/chats/${ID}.jsonl`), null);

// Its way into the library (pipeline/chat.py let_in) only has the tools it names, and isn't listed as an agent
const conn = "a".repeat(16), secret = "b".repeat(48);
const letIn = (more) => env.MEDIA.put(`auth/agents/${conn}.json`, JSON.stringify({ id: conn, name: "Chat", kind: "chat", scopes: ["read", "write"], tools: ["search", "tag"],
  used_at: Date.now(), access: createHash("sha256").update(secret).digest("hex"), access_until: Date.now() + 1e5, ...more }));
const ask = (method, params) => mcp({ env, waitUntil() {}, request: new Request(`${O}/mcp`, { method: "POST", headers: { authorization: `Bearer dsk_${conn}_${secret}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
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
console.log("chat ok");
