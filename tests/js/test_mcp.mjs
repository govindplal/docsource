// The MCP server and signing in, through the site's real gate
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { FakeBucket } from "./fakebucket.mjs";
import { FakeD1 } from "./faked1.mjs";
import { onRequest as gate } from "../../functions/_middleware.js";
import { onRequest as mcp } from "../../functions/mcp.js";
import { onRequest as ingest } from "../../functions/api/ingest.js";
import { onRequestGet as authorize } from "../../functions/oauth/authorize.js";
import { onRequestPost as token } from "../../functions/oauth/token.js";
import { onRequestPost as register } from "../../functions/oauth/register.js";
import { onRequestGet as share } from "../../functions/share.js";
import { onRequestPost as add } from "../../functions/api/add.js";
import { linksIn } from "../../lib/pages.js";
import * as agents from "../../functions/api/agents.js";
import { words, about, forget } from "../../lib/search-index.js";
import { search as find } from "../../lib/search.js";

const O = "https://docsource.example";
const env = { SITE_PASSWORD: "test-only", MEDIA: new FakeBucket({ "media/ig/abc/0.jpg": "JPEG", "data/state.json": { last_run: { finished_at: Date.now() / 1000 } } }), DB: new FakeD1() };
const routes = { "/mcp": mcp, "/api/ingest": ingest, "/oauth/token": token, "/oauth/register": register, "/oauth/authorize": authorize, "/share": share, "/api/add": add,
  "/api/agents": (c) => (c.request.method === "GET" ? agents.onRequestGet(c) : agents.onRequestPost(c)) };
const waits = [];
const send = async (path, init = {}) => {
  const request = new Request(path.startsWith("http") ? path : O + path, { redirect: "manual", ...init });
  const ctx = { request, env, data: {}, waitUntil: (p) => waits.push(p) };
  const res = await gate({ ...ctx, next: () => routes[new URL(request.url).pathname]?.(ctx) ?? new Response("page") });
  await Promise.all(waits.splice(0));
  return res;
};

await words(env, [
  { id: "ig:abc", platform: "ig", passages: [["caption", "", null, "Best biriyani in Kochi"], ["notes", "", null, "Kayees restaurant food"], ["said", "0", 75, "you have to try the biriyani here"]] },
  { id: "x:9", platform: "x", passages: [["caption", "", null, "A thread about databases"]] },
  { id: "x:10", platform: "x", passages: [["caption", "", null, "biriyani meme"]] },
]);
await about(env, [
  { id: "ig:abc", platform: "ig", about: "Kayees biriyani", category: "Food", saved_at: 1766000000, visible: true, card: { title: "Kayees", url: "https://www.instagram.com/p/abc/", tags: ["biriyani"], summary: "Food spot", place: "Kochi", media: [{ type: "image", key: "media/ig/abc/0.jpg" }] } },
  { id: "x:9", platform: "x", about: "Databases", category: "Tech", saved_at: 1766100000, visible: true, card: { title: "Databases thread" } },
  { id: "x:10", platform: "x", about: "Meme", category: "Fun", saved_at: 1766200000, visible: false, card: { title: "Meme" } },
]);

// ---------- the gate ----------
assert.equal((await send("/")).status, 200); // the login page
assert.match(await (await send("/")).text(), /Password/);
assert.equal((await send("/api/agents")).status, 401);
let res = await send("/mcp", { method: "POST", body: "{}" });
assert.equal(res.status, 401);
assert.match(res.headers.get("www-authenticate"), /resource_metadata="https:\/\/docsource\.example\/\.well-known\/oauth-protected-resource\/mcp"/);
const login = async (next) => send("/login", { method: "POST", body: new URLSearchParams({ password: "test-only", next }) });
res = await login("/oauth/authorize?a=1&b=2");
assert.equal(res.headers.get("location"), "/oauth/authorize?a=1&b=2");
const cookie = res.headers.get("set-cookie").split(";")[0];
for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com", "/\t/evil.com", "/a\\b"]) assert.equal((await login(bad)).headers.get("location"), "/", bad);
assert.match(await (await send("/x?q=%22%3E<b>")).text(), /value="\/x\?q=%22%3E%3Cb%3E"/);

// ---------- signing in ----------
const meta = await (await send("/.well-known/oauth-protected-resource/mcp")).json();
assert.equal(meta.resource, `${O}/mcp`);
const as = await (await send("/.well-known/oauth-authorization-server")).json();
assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
const CB = "https://claude.ai/api/mcp/auth_callback";
assert.equal((await send("/oauth/register", { method: "POST", body: JSON.stringify({ redirect_uris: ["http://evil.com/cb"] }) })).status, 400);
assert.equal((await send("/oauth/register", { method: "POST", body: JSON.stringify({ redirect_uris: ["javascript:alert(1)"] }) })).status, 400);
const client = await (await send("/oauth/register", { method: "POST", body: JSON.stringify({ client_name: "Claude <b>", redirect_uris: [CB, "http://localhost:3000/callback"] }) })).json();
const verifier = randomBytes(32).toString("base64url"), challenge = createHash("sha256").update(verifier).digest("base64url");
const ask = (extra = {}) => new URLSearchParams({ client_id: client.client_id, redirect_uri: CB, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "s1", scope: "read write", resource: `${O}/mcp`, ...extra });
assert.match(await (await send(`/oauth/authorize?${ask()}`)).text(), /Password/); // the password comes first
const signedIn = { cookie };
res = await send(`/oauth/authorize?${ask()}`, { headers: signedIn });
let html = await res.text();
assert.match(html, /Claude &lt;b&gt;/);
assert.equal(res.headers.get("x-frame-options"), "DENY");
assert.equal((await send(`/oauth/authorize?${ask({ redirect_uri: "https://evil.com/cb" })}`, { headers: signedIn })).status, 400);
assert.equal((await send(`/oauth/authorize?${ask({ client_id: client.client_id.slice(0, -2) + "xx" })}`, { headers: signedIn })).status, 400);
assert.equal((await send(`/oauth/authorize?${ask({ redirect_uri: "http://localhost:51234/callback" })}`, { headers: signedIn })).status, 200); // any port here
assert.match((await send(`/oauth/authorize?${ask({ code_challenge_method: "plain" })}`, { headers: signedIn })).headers.get("location"), /error=invalid_request/);

// Claude says who it is with a web address instead of registering. Fetched as Cloudflare does for our compatibility_date:
// it won't take redirect: "error" at all
const HOSTED = "https://claude.example/client", webFetch = globalThis.fetch;
let served = () => Response.json({ client_id: HOSTED, client_name: "Claude", redirect_uris: [CB, "http://localhost/callback"] });
globalThis.fetch = async (u, init = {}) => { if (!["follow", "manual", undefined].includes(init.redirect)) throw new TypeError("Invalid redirect value"); return served(); };
const hosted = (extra) => send(`/oauth/authorize?${ask({ client_id: HOSTED, ...extra })}`, { headers: signedIn });
assert.match(await (await hosted()).text(), /Let “Claude” use/);
assert.equal((await hosted({ redirect_uri: "http://localhost:51234/callback" })).status, 200);
assert.equal((await hosted({ redirect_uri: "https://evil.com/cb" })).status, 400);
served = () => new Response(null, { status: 302, headers: { location: "https://evil.com/client" } }); // sent elsewhere: not vouched for
assert.equal((await hosted()).status, 400);
served = () => Response.json({ client_id: "https://evil.com/client", redirect_uris: [CB] });
assert.equal((await hosted()).status, 400);
globalThis.fetch = webFetch;

const answer = (a, headers = { ...signedIn, origin: O }) => { const f = ask(); for (const [k, v] of Object.entries(a)) f.set(k, v); return send("/oauth/authorize", { method: "POST", headers, body: f }); };
assert.equal((await answer({ answer: "allow" }, { ...signedIn, origin: "https://evil.com" })).status, 400);
assert.match((await answer({ answer: "deny" })).headers.get("location"), /error=access_denied/);
const codeOf = async (a) => { const to = new URL((await answer(a)).headers.get("location")); assert.equal(to.searchParams.get("state"), "s1"); assert.equal(to.searchParams.get("iss"), O); return to.searchParams.get("code"); };
const trade = (f) => send("/oauth/token", { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: client.client_id, redirect_uri: CB, code_verifier: verifier, ...f }) });
let code = await codeOf({ answer: "allow", write: "1" });
assert.equal((await trade({ code, code_verifier: "wrong" })).status, 400);
assert.equal((await trade({ code })).status, 400); // used up by the failed try
code = await codeOf({ answer: "allow", write: "1" });
const got = await (await trade({ code })).json();
assert.equal(got.scope, "read write");
assert.equal((await trade({ code })).status, 400);
const readOnly = await (await trade({ code: await codeOf({ answer: "allow" }) })).json();
assert.equal(readOnly.scope, "read");
// Nothing usable is stored
for (const [k, v] of env.MEDIA.files) for (const t of [got, readOnly]) assert.ok(!v.includes(t.access_token.split("_")[2]) && !v.includes(t.refresh_token.split("_")[2]), k);
// Renewing: the old token stops, a lost answer can be asked for again
const renew = async (t, id = client.client_id) => send("/oauth/token", { method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: t, client_id: id }) });
assert.equal((await renew(got.refresh_token, "someone-else")).status, 400);
const fresh1 = await (await renew(got.refresh_token)).json();
const fresh = await (await renew(got.refresh_token)).json();
assert.equal((await renew(fresh1.refresh_token)).status, 400);
const bearer = (t) => ({ authorization: `Bearer ${t}` });

// ---------- the earlier protocol ----------
let n = 0;
const old = async (method, params, t = fresh.access_token, headers = {}) => send("/mcp", { method: "POST", headers: { ...bearer(t), "content-type": "application/json", "mcp-protocol-version": "2025-11-25", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }) });
assert.equal((await old("ping", {}, got.access_token)).status, 401);
const hello = await (await old("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })).json();
assert.equal(hello.result.protocolVersion, "2025-06-18");
assert.equal((await send("/mcp", { method: "POST", headers: bearer(fresh.access_token), body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) })).status, 202);
assert.equal((await send("/mcp", { headers: bearer(fresh.access_token) })).status, 405);
assert.equal((await old("ping", {}, fresh.access_token, { origin: "https://evil.com" })).status, 403);
const names = (await (await old("tools/list")).json()).result.tools.map((t) => t.name);
assert.ok(names.includes("search") && names.includes("save_note") && names.length === 20, names.join());
assert.deepEqual((await (await old("tools/list", {}, readOnly.access_token)).json()).result.tools.map((t) => t.name), ["search", "get", "recent", "count", "connections", "lists", "overview", "picture", "recall", "working_on"]);
const call = async (name, args = {}, t) => { const r = (await (await old("tools/call", { name, arguments: args }, t)).json()); if (r.error) return r; const c = r.result.content[0]; return r.result.isError ? { failed: c.text } : c.type === "image" ? c : JSON.parse(c.text); };

let r = await call("search", { query: "biriyani" });
assert.deepEqual(r.results.map((x) => x.id), ["ig:abc"]); // the hidden meme stays out
assert.equal(r.results[0].link, `${O}/#p/ig%3Aabc`);
assert.equal((await call("search", { query: "biriyani", include_hidden: true })).results.length, 2);
assert.equal((await call("search", { query: "biriyani", source: "documents" })).results.length, 0);
assert.match((await call("search", { query: "x", limit: 500 })).failed, /whole number from 1 to 50/);
assert.match((await call("search", {})).failed, /query is missing/);
assert.equal((await call("nope")).error.code, -32602);
r = await call("get", { id: "ig:abc" });
assert.match(r.text, /## Caption\nBest biriyani in Kochi/);
assert.match(r.text, /\[1:15\] you have to try/);
assert.deepEqual((await call("recent")).results.map((x) => x.id), ["x:9", "ig:abc"]);
assert.deepEqual((await call("recent", { tag: "Biriyani" })).results.map((x) => x.id), ["ig:abc"]);
assert.deepEqual((await call("recent", { words: "nothing like this" })), { results: [], total: 0, more: false });
let page = await call("recent", { limit: 1, offset: 1 });
assert.deepEqual([page.results.map((x) => x.id), page.total, page.more], [["ig:abc"], 2, false]);
// Counting is exact: every form of a word, the word itself, words in different places, alternatives, phrases
assert.deepEqual(await call("count", { words: "databases" }), { saves: 1, exactly: 1 });
assert.deepEqual(await call("count", { words: "database" }), { saves: 1, exactly: 0 });
assert.equal((await call("count", { words: "biriyani" })).saves, 1); // the meme is hidden
assert.equal((await call("count", { words: "biriyani", include_hidden: true })).saves, 2);
// What's said and shown counts only while the video does: not in the bin (kept as text), nor just for fun
const three = [["a1", {}, true], ["a2", { text_only: true }, true], ["a3", {}, false]];
await words(env, three.map(([id]) => ({ id: `ig:${id}`, platform: "ig", passages: [["caption", "", null, `sourdough ${id}`], ["said", "0", 5, "hydration"], ["screen", "", null, "levain"]] })));
await about(env, three.map(([id, card, visible]) => ({ id: `ig:${id}`, platform: "ig", about: id, category: "Food", saved_at: 1766000000, visible, card: { title: id, ...card } })));
for (const w of ["hydration", "levain"]) {
  assert.deepEqual((await find(env, w)).results.map((r) => r.id), ["ig:a1"], w);
  assert.equal((await call("count", { words: w, include_hidden: true })).saves, 1, w);
}
assert.deepEqual((await find(env, "sourdough")).results.map((r) => r.id).sort(), ["ig:a1", "ig:a2", "ig:a3"]); // their own words still do
await forget(env, three.map(([id]) => `ig:${id}`), []);
assert.equal((await call("count", { words: "kochi kayees" })).saves, 1); // one in the caption, one in the notes
assert.equal((await call("count", { words: "\"kochi kayees\"" })).saves, 0);
assert.equal((await call("count", { words: "\"in kochi\" OR databases" })).saves, 2);
assert.equal((await call("count", { words: "x\" OR 1=1 --" })).saves, 0);
assert.deepEqual((await call("count", { by: "category" })).split, { Food: 1, Tech: 1 });
assert.deepEqual((await call("count", { by: "tag" })).split, { biriyani: 1 });
assert.deepEqual((await call("count", { by: "place" })).split, { Kochi: 1 });
const months = await call("count", { by: "month_saved", after: "2025-12-18" });
assert.deepEqual(months.split, { "2025-12": 1 });
assert.match(months.dates, /Nothing can be said .* before 2025-12-1/);
assert.equal((await call("picture", { id: "ig:abc" })).data, Buffer.from("JPEG").toString("base64"));

// Writing
assert.match((await call("tag", { ids: ["x:9"], add: ["db"] }, readOnly.access_token)).failed, /may only read/);
await Promise.all([call("tag", { ids: ["x:9"], add: ["db"] }), call("tag", { ids: ["ig:abc"], add: ["kochi trip"] }), call("add_to_list", { ids: ["ig:abc"], list: "Places to eat" })]); // at once: none is lost
assert.deepEqual(env.MEDIA.json("data/tags.json"), { "x:9": { add: ["db"], hide: [] }, "ig:abc": { add: ["kochi trip"], hide: [] } });
assert.equal(env.MEDIA.json("data/activity.json").events.length, 3);
assert.match(env.MEDIA.json("data/activity.json").events[0].by, /^agent:Claude/);
assert.equal(env.MEDIA.files.has("data/lock.json"), false);
assert.deepEqual((await call("recent", { tag: "db" })).results.map((x) => x.id), ["x:9"]);
assert.equal((await call("count", { tag: "DB" })).saves, 1);
assert.equal((await call("lists", { name: "places to eat" })).entries[0].title, "Kochi");
assert.deepEqual((await call("get", { id: "ig:abc" })).on_lists, ["Places to eat"]);
r = await call("tag", { ids: ["x:9", "ig:abc", "x:10"], add: ["together"] });
assert.equal(r.done.length, 3);
assert.deepEqual(["x:9", "ig:abc", "x:10"].map((id) => env.MEDIA.json("data/tags.json")[id].add.at(-1)), ["together", "together", "together"]);
assert.equal(env.MEDIA.json("data/activity.json").events.length, 6);
assert.match((await call("tag", { ids: ["x:404"], add: ["a"] })).failed, /Not in the library/);

const note = await call("save_note", { title: "Kochi trip", text: "Things to pack\n\n- **Umbrella** for the monsoon", tags: ["Travel"] });
assert.match(note.id, /^nb:[\w-]+$/);
r = await call("search", { query: "umbrella" });
assert.equal(r.results[0].id, note.id);
assert.equal(r.results[0].source, "Note");
assert.deepEqual([...env.MEDIA.files.keys()].filter((k) => k.startsWith("docs-inbox/nb_")).length, 1);
await call("update_note", { id: note.id, append: "- sunscreen" });
r = await call("get", { id: note.id });
assert.match(r.text, /Umbrella[\s\S]*sunscreen/);
assert.deepEqual(r.tags, ["travel"]);
assert.match((await call("update_note", { id: "x:9", text: "changed" })).failed, /Only notes/);
await call("update_note", { id: note.id, text: "z".repeat(50000) });
r = await call("get", { id: note.id });
assert.equal(r.next_offset, 20000);
assert.equal((await call("get", { id: note.id, offset: 40000 })).text.length, 10000);
assert.equal((await call("search", { query: "umbrella" })).results.length, 0); // the old words are gone

await call("move_to_bin", { ids: [note.id] });
assert.ok(!(await call("recent")).results.some((x) => x.id === note.id));
assert.deepEqual((await call("restore", { ids: [note.id, "x:9"] })).restored, [note.id]);
assert.match((await call("save_link", { links: ["not a link"] })).failed, /None of those/);
assert.equal((await call("save_link", { links: ["https://x.com/a/status/123", "https://www.instagram.com/reel/AbCde/", "https://example.com/a"] })).saving.length, 3);
assert.equal((await call("overview")).sources.Instagram, 1);

// ---------- the 2026-07-28 protocol ----------
const P = "io.modelcontextprotocol/";
const now = async (method, params = {}, { headers = {}, meta = {}, name } = {}) => send("/mcp", { method: "POST",
  headers: { ...bearer(fresh.access_token), "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(name || params.name ? { "mcp-name": name || params.name } : {}), ...headers },
  body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params: { ...params, _meta: { [`${P}protocolVersion`]: "2026-07-28", [`${P}clientCapabilities`]: {}, ...meta } } }) });
r = await (await now("server/discover")).json();
assert.ok(r.result.supportedVersions.includes("2026-07-28") && r.result._meta[`${P}serverInfo`].name === "docsource" && r.result.resultType === "complete");
r = await (await now("tools/list")).json();
assert.equal(r.result.cacheScope, "private");
assert.ok(r.result.ttlMs > 0);
r = await (await now("tools/call", { name: "search", arguments: { query: "databases" } })).json();
assert.equal(JSON.parse(r.result.content[0].text).results[0].id, "x:9");
assert.equal((await now("tools/call", { name: "search", arguments: { query: "databases" } }, { name: `=?base64?${btoa("search")}?=` })).status, 200);
const wrong = async (p, status, c) => { const res = await p; assert.equal(res.status, status); assert.equal((await res.json()).error.code, c); };
await wrong(now("tools/call", { name: "search", arguments: {} }, { name: "get" }), 400, -32020);
await wrong(now("tools/list", {}, { headers: { "mcp-method": "ping" } }), 400, -32020);
await wrong(now("tools/list", {}, { meta: { [`${P}protocolVersion`]: "2099-01-01" } }), 400, -32022);
await wrong(now("tools/list", {}, { meta: { [`${P}clientCapabilities`]: undefined } }), 400, -32602);
await wrong(now("resources/list"), 404, -32601);

// ---------- tokens made on the site, and the Drive script ----------
const make = (body) => send("/api/agents", { method: "POST", headers: { ...signedIn, origin: O }, body: JSON.stringify(body) });
assert.equal((await send("/api/agents", { method: "POST", headers: { ...signedIn, origin: "https://evil.com" }, body: "{}" })).status, 403);
const drive = await (await make({ name: "Drive", scopes: ["docs"] })).json();
assert.equal((await old("ping", {}, drive.token)).status, 401); // it can't read the library
assert.equal((await send("/api/ingest", { headers: bearer(fresh.access_token) })).status, 401); // and agents can't send documents this way
const f = new FormData();
f.set("meta", JSON.stringify({ id: "gd:1a2b3c4d5e6f", title: "Plan", url: "https://docs.google.com/document/d/1/edit", type: "Google Doc", name: "file.md", version: "7" }));
f.set("file", new Blob(["# Plan"]), "file.md");
assert.equal((await send("/api/ingest", { method: "POST", headers: bearer(drive.token), body: f })).status, 200);
r = await (await send("/api/ingest", { headers: bearer(drive.token) })).json();
assert.deepEqual(r.waiting, ["1a2b3c4d5e6f"]);
r = await (await send("/api/agents", { headers: signedIn })).json();
assert.equal(r.agents.length, 3);
assert.deepEqual(r.sources.drive, { docs: 0, waiting: 1 }); // sent, not read yet
assert.ok(!JSON.stringify(r).includes("access\"") && !JSON.stringify(r).includes("refresh"));
await make({ revoke: drive.id });
assert.equal((await send("/api/ingest", { headers: bearer(drive.token) })).status, 401);

// ---------- web pages: from the phone's share menu, the extension and Add ----------
const waiting = (p) => [...env.MEDIA.files].filter(([k]) => k.startsWith(p)).map(([, v]) => v);
const pagesBefore = waiting("docs-inbox/wb_").length;
const shared = `/share?title=${encodeURIComponent("A <b>guide</b>")}&text=${encodeURIComponent("Read this https://www.blog.example.com/guide?utm_source=x&id=2#part).")}`;
assert.match(await (await send(shared)).text(), /Password/); // signed out: nothing is saved…
assert.equal(waiting("docs-inbox/wb_").length, pagesBefore);
assert.equal((await login(shared)).headers.get("location"), shared); // …and signing in carries on with it
html = await (await send(shared, { headers: { ...signedIn, "sec-fetch-site": "none" } })).text();
assert.match(html, /Saved[\s\S]*A &lt;b&gt;guide/);
const saved = JSON.parse(waiting("docs-inbox/wb_").at(-1));
assert.equal(saved.url, "https://www.blog.example.com/guide?id=2");
assert.match(saved.id, /^wb:[a-f0-9]{24}$/);
html = await (await send("/share?url=https://evil.example.com/x", { headers: { ...signedIn, "sec-fetch-site": "cross-site" } })).text();
assert.match(html, /Save this to docsource\?/); // a link on another site only asks
assert.ok(!waiting("docs-inbox/").some((v) => v.includes("evil.example")));
const form = new FormData();
form.set("links", "https://blog.example.com/long?fbclid=1"); form.set("title", "Long"); form.set("html", new Blob(["<p>words</p>"]), "page.html");
assert.equal((await send("/api/add", { method: "POST", headers: signedIn, body: form })).status, 200);
const sent = waiting("docs-inbox/wb_").map((v) => JSON.parse(v)).find((v) => v.title === "Long");
assert.equal(env.MEDIA.files.get(sent.file), "<p>words</p>");
assert.deepEqual(linksIn("see (https://a.com/b) and https://en.wikipedia.org/wiki/X_(film), ok"), ["https://a.com/b", "https://en.wikipedia.org/wiki/X_(film)"]);
assert.equal((await send("/manifest.webmanifest")).status, 200);

// Words without a link are a note of your own
const thought = new FormData(); thought.set("links", "Agents fail at the edges of their tools\nnot in the middle");
r = await (await send("/api/add", { method: "POST", headers: signedIn, body: thought })).json();
assert.match(r.note, /^nb:/);
assert.equal((await call("search", { query: "edges tools" })).results[0].title, "Agents fail at the edges of their tools");

// Connections: what's close in meaning, less what you dismissed, after the ones you made
import { connect, near } from "../../lib/connections.js";
const other = (await call("save_note", { title: "Something else", text: "Only a little like it" })).id;
env.VECTORS = { queryById: async (id) => ({ matches: [["ig:abc#p", 0.99], [`${r.note}#p`, 0.8], [`${r.note}#c1`, 0.79], [`${other}#p`, 0.7], ["x:123#p", 0.6]].filter(([v]) => v !== `${id}#p`).map(([v, score]) => ({ id: v, score })) }) };
assert.deepEqual(await near(env, "ig:abc"), [{ id: r.note, score: 0.8 }, { id: other, score: 0.7 }, { id: "x:123", score: 0.6 }]);
assert.deepEqual((await call("connections", { id: "ig:abc" })).connections.map((x) => [x.id, x.connected, x.weight]), [[r.note, true, 0.8], [other, false, 0.7]]); // the weaker one too, with its weight. x:123 is in the bin
await call("connect", { a: r.note, b: "ig:abc" });
const together = (await call("connections", { id: "ig:abc" })).connections;
assert.equal(together[0].connected, true);
assert.match(Object.values(env.MEDIA.json("data/connections.json").pairs)[0].by, /^agent:/);
await connect(env, "ig:abc", r.note, "open");
await connect(env, "ig:abc", r.note, "no");
assert.deepEqual((await call("connections", { id: "ig:abc" })).connections.map((x) => x.id), [other]);
assert.deepEqual(Object.values((await connect(env, r.note, "ig:abc", "clear")).pairs).map((p) => p.n), [1]);
await assert.rejects(connect(env, "ig:abc", "ig:abc", "keep"), /same thing/);
// Once the sync has weighed them, its weights are used
import { near as weigh } from "../../lib/search-index.js";
await weigh(env, [["ig:abc", '[["x:123",0.91]]'], ["x:123", '[["ig:abc",0.91]]']]);
assert.deepEqual(await near(env, "ig:abc"), [{ id: "x:123", score: 0.91 }]);
await weigh(env, [["ig:abc", ""]]);
delete env.VECTORS;
assert.deepEqual(await near(env, "ig:abc"), []);

// Your clicks and a rule at the same moment: neither is lost
import { onRequestPost as override } from "../../functions/api/override.js";
import { onRequestPost as remove } from "../../functions/api/delete.js";
const post = (fn, body) => fn({ request: new Request(O, { method: "POST", body: JSON.stringify(body) }), data: { env } });
await Promise.all([post(override, { id: "ig:abc", keep: false }), post(override, { id: "x:9", keep: true }), post(override, { id: "x:10", group: "Later" }), post(remove, { ids: ["x:1"] }), post(remove, { ids: ["x:2"] })]);
assert.deepEqual(env.MEDIA.json("data/keep.json"), { "ig:abc": false, "x:9": true });
assert.deepEqual(env.MEDIA.json("data/groups.json"), { "x:10": "Later" });
assert.deepEqual(env.MEDIA.json("data/deleted.json").ids.sort(), ["x:1", "x:2"]);

console.log("mcp ok");
