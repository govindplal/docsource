// Several people in one docsource, through the real gate: who gets in, and that nobody can see or change what's someone else's
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { FakeBucket } from "./fakebucket.mjs";
import { FakeD1 } from "./faked1.mjs";
import { onRequest as gate } from "../../functions/_middleware.js";
import { libraryOf, TABLES } from "../../lib/people.js";

const O = "https://docsource.example", FN = new URL("../../functions/", import.meta.url);

// Only the gate may touch the site's own env. Everything else gets a library from it, and the doors with their own
// tokens and keys look up whose
const doors = ["mcp.js", "api/ingest.js", "api/search-sync.js"];
const routes = {};
for (const f of readdirSync(FN, { recursive: true }).filter((n) => n.endsWith(".js") && n !== "_middleware.js")) {
  const code = readFileSync(new URL(f, FN), "utf8");
  for (const [, args] of code.matchAll(/onRequest\w*\s*(?:=\s*(?:async\s*)?)?\(\{([^)]*)\}\)/g)) {
    assert.doesNotMatch(args.replace(/data: \{ env(: site)? \}/, ""), /\benv\b/, `${f} reads the site's own env`);
    if (doors.includes(f)) assert.match(args, /env: site/, f);
  }
  if (doors.includes(f)) assert.match(code, /libraryOf\(site, /, f);
  if (!f.startsWith("media")) routes[`/${f.slice(0, -3)}`] = await import(new URL(f, FN));
}
const media = await import(new URL("media/[[path]].js", FN));
for (const f of readdirSync(new URL("../../lib/", import.meta.url)).concat("../schema/search.sql")) {
  for (const [, name] of readFileSync(new URL(f, new URL("../../lib/", import.meta.url)), "utf8").matchAll(/CREATE (?:VIRTUAL TABLE|TABLE|INDEX) IF NOT EXISTS (\w+)/g)) {
    assert.ok(TABLES.includes(name), `${name} isn't in TABLES (lib/people.js), so everyone would share it`);
  }
}

class FakeVectors { // like Vectorize: one set of ids for everyone, searched by namespace
  all = new Map();
  async upsert(list) { for (const v of list) { assert.ok(v.id.length <= 64 && v.namespace); this.all.set(v.id, v); } }
  async deleteByIds(ids) { for (const id of ids) this.all.delete(id); }
  async query(_, { namespace }) { return { matches: [...this.all.values()].filter((v) => v.namespace === namespace).map((v) => ({ id: v.id, score: 0.9 })) }; }
  async queryById(id, how) { return this.query(null, how); }
}
const vector = Buffer.from(new Float32Array(768).fill(0.1).buffer).toString("base64");
const AI = { run: async (model, input) => (input.dimensions ? { data: input.messages.map(() => ({ embedding: vector })) } : { response: [] }) };
const env = { SITE_PASSWORD: "test-only", GOOGLE_CLIENT_ID: "app", MEDIA: new FakeBucket({ "data/tags.json": { "ig:abc": { add: ["mine"] } }, "data/index.json": { items: [{ id: "ig:abc", text: "the owner's" }] }, "media/up/1/0.jpg": "OWNER",
  "config/chat.json": { ready: true, url: "https://modal.example" } }), DB: new FakeD1(), VECTORS: new FakeVectors(), AI };

// Google, with keys of our own
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 }), other = generateKeyPairSync("rsa", { modulusLength: 2048 });
globalThis.fetch = async (url) => {
  if (String(url).includes("googleapis.com/oauth2")) return Response.json({ keys: [{ ...pair.publicKey.export({ format: "jwk" }), kid: "k" }] });
  if (String(url).includes("api.notion.com")) return Response.json({});
  throw new Error(`nobody should ask ${url}`);
};
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (claims, { key = pair.privateKey, head = { alg: "RS256", kid: "k" } } = {}) => {
  const t = Math.floor(Date.now() / 1000), body = `${b64(head)}.${b64({ iss: "https://accounts.google.com", aud: "app", email_verified: true, iat: t, exp: t + 3600, ...claims })}`;
  return `${body}.${sign("sha256", Buffer.from(body), key).toString("base64url")}`;
};

const send = async (path, { cookie = "", ...init } = {}) => {
  const request = new Request(O + path, { redirect: "manual", ...init, headers: { origin: O, cookie, ...init.headers } });
  const waits = [], ctx = { request, env, data: {}, waitUntil: (p) => waits.push(p) }, at = new URL(request.url).pathname;
  const res = await gate({ ...ctx, next: async () => {
    if (at.startsWith("/media/")) return media.onRequestGet({ ...ctx, params: { path: at.slice(7).split("/") } });
    const m = routes[at], verb = request.method[0] + request.method.slice(1).toLowerCase();
    return m ? (m[`onRequest${verb}`] || m.onRequest)(ctx) : new Response("page");
  } });
  await Promise.all(waits);
  return res;
};
const get = async (who, path) => (await send(path, { cookie: who })).json();
const post = async (who, path, body) => (await send(path, { cookie: who, method: "POST", body: body instanceof FormData ? body : JSON.stringify(body) })).json();
const cookieOf = (res) => res.headers.get("set-cookie").split(";")[0];
const form = (o) => ({ method: "POST", body: new URLSearchParams(o) });

// ---------- signing in ----------
const owner = cookieOf(await send("/login", form({ password: "test-only" })));
assert.match(await (await send("/")).text(), /Sign in with Google[\s\S]*Password/);
const google = async (email, claims = {}, how, spoil = (c) => c) => {
  const go = await send("/login", form({ google: "1", next: "/share?url=x" })), nonce = new URL(go.headers.get("location")).searchParams.get("nonce");
  assert.equal(new URL(go.headers.get("location")).searchParams.get("redirect_uri"), `${O}/login`);
  return send("/login", { ...form({ id_token: token({ email, nonce, ...claims }, how) }), cookie: spoil(cookieOf(go)), headers: { origin: "https://accounts.google.com" } });
};
assert.equal((await google("jane.doe@gmail.com")).status, 401, "not let in yet");
assert.equal((await post(owner, "/api/people", { add: "not an address" })).error, "That isn't an email address");
await post(owner, "/api/people", { add: "Jane.Doe@gmail.com" });
await post(owner, "/api/people", { add: "sam@work.example" });
const inn = await google("janedoe@gmail.com"), jane = cookieOf(inn), sam = cookieOf(await google("sam@work.example"));
assert.equal(inn.headers.get("location"), "/share?url=x");
for (const [what, res] of Object.entries({
  "not confirmed": await google("janedoe@gmail.com", { email_verified: false }), "another app's": await google("janedoe@gmail.com", { aud: "x" }), old: await google("janedoe@gmail.com", { exp: 1000 }),
  "not Google's": await google("janedoe@gmail.com", { iss: "https://eve.example" }), "signed by someone else": await google("janedoe@gmail.com", {}, { key: other.privateKey }),
  "not signed": await google("janedoe@gmail.com", {}, { head: { alg: "none", kid: "k" } }), "made for another browser": await google("janedoe@gmail.com", { nonce: "0" }), "no cookie": await google("janedoe@gmail.com", {}, undefined, () => ""),
  "dots matter elsewhere": await google("s.am@work.example"),
})) assert.equal(res.status, 401, what);
assert.match(await (await send("/login", form({ error: "access_denied" }))).text(), /Google didn&#39;t sign you in/);
const janeId = jane.match(/=([a-f0-9]{8})\./)[1], samId = sam.match(/=([a-f0-9]{8})\./)[1];
for (const bad of [jane.replace(janeId, samId), `ds_session=${janeId}.`, `ds_session=${janeId}`, owner.replace("=", `=${janeId}.`)]) assert.equal((await send("/api/items", { cookie: bad })).status, 401, "a made-up session");
assert.equal((await post(jane, "/api/people", { add: "eve@work.example" })).error, "Only the owner can do this");
assert.deepEqual((await get(jane, "/api/meta")).me, { owner: false, email: "jane.doe@gmail.com", own: false });

// ---------- a library each ----------
const mine = () => JSON.stringify([...env.MEDIA.files].filter(([k]) => !k.startsWith("people/") && !k.startsWith("auth/")).sort()) + JSON.stringify(TABLES.filter((t) => t !== "posts_saved").map((t) => env.DB.db.prepare(`SELECT * FROM ${t}`).all()))
  + JSON.stringify([...env.VECTORS.all].filter(([id]) => !/^[a-f0-9]{8}:/.test(id)));
const syncAs = async (who, op, body) => {
  env.MEDIA.files.set(`auth/sort-ai/${"a".repeat(64)}.json`, "{}");
  const r = await (await send("/api/search-sync", { method: "POST", body: JSON.stringify({ op, ...body }), headers: { "x-docsource-key": "a".repeat(64), "x-docsource-who": who } })).json();
  env.MEDIA.files.delete(`auth/sort-ai/${"a".repeat(64)}.json`);
  return r;
};
const fill = async (who, words) => { // the same save, in different libraries
  await syncAs(who, "words", { posts: [{ id: "ig:abc", platform: "ig", passages: [["caption", "", null, `${words} biriyani`]] }] });
  await syncAs(who, "about", { posts: [{ id: "ig:abc", platform: "ig", about: words, category: "Food", saved_at: 1766000000, visible: true, card: { title: words } }] });
  await syncAs(who, "near", { rows: [["ig:abc", `[["x:${words}",0.9]]`]] });
  await syncAs(who, "vectors", { upsert: [{ id: "ig:abc#p", values: [1], namespace: "about" }] });
};
await fill("", "ownersword");
await post(owner, "/api/memory", { add: "I live in Kochi" });
const CHAT = "00000000-0000-0000-0000-000000000000";
env.MEDIA.files.set(`data/chats/${CHAT}.json`, "{}");
const before = mine();
await fill(janeId, "janesword");
await fill(samId, "samsword");
assert.equal((await syncAs("ffffffff", "words", { posts: [] })).error, "There's nobody like that");

for (const [who, word] of [[jane, "janesword"], [sam, "samsword"], [owner, "ownersword"]]) {
  for (const w of ["ownersword", "janesword", "samsword"]) assert.equal((await get(who, `/api/find?words=${w}`)).ids.length, w === word ? 1 : 0, `${word} looking for ${w}`);
  const found = JSON.stringify(await get(who, "/api/search?q=biriyani"));
  assert.ok(found.includes(word) && !/[a-f0-9]{8}[:-]/.test(found) && ["ownersword", "janesword", "samsword"].filter((w) => found.includes(w)).length === 1, found);
  assert.equal((await get(who, "/api/related?id=ig:abc")).near[0].id, `x:${word}`);
}
assert.equal(env.VECTORS.all.size, 4); // a memory's too
assert.equal(new Set([...env.VECTORS.all.values()].map((v) => v.namespace)).size, 4, "each is searched apart");

await post(jane, "/api/act", { op: "run", post: { id: "ig:abc" }, actions: [{ type: "tag", add: ["janes tag"], remove: [] }] });
await post(jane, "/api/act", { op: "bin", ids: ["ig:abc"] });
await post(jane, "/api/act", { op: "empty" });
await post(jane, "/api/override", { id: "ig:abc", keep: false });
await post(jane, "/api/memory", { add: "I live in Lisbon" });
const photos = new FormData();
photos.append("links", "https://x.com/a/status/1"); photos.append("doc", new File(["PHOTO"], "beach.jpg", { type: "image/jpeg" }));
await post(jane, "/api/add", photos);
await syncAs(janeId, "forget", { ids: ["ig:abc"], vectors: ["ig:abc#p"] });
await send(`/api/chat?id=${CHAT}`, { method: "DELETE", cookie: jane });
assert.equal(mine(), before, "nothing of the owner's changed");

const janes = await get(jane, "/api/meta"), sams = await get(sam, "/api/meta"), owners = await get(owner, "/api/meta");
assert.deepEqual([janes.deleted, sams.deleted, owners.deleted], [["ig:abc"], [], []]);
assert.deepEqual([janes.tags["ig:abc"]?.add, sams.tags, owners.tags["ig:abc"].add], [["janes tag"], {}, ["mine"]]);
assert.deepEqual([janes.status.inbox, owners.status.inbox], [1, 0]);
assert.deepEqual([janes.chat, owners.chat.claude.ready], [{ free: true, claude: null }, true]); // Claude is on the owner's plan
assert.equal((await post(jane, "/api/chat", { check: true })).error, "Claude in the chat is on the owner's own plan");
const said = async (who) => JSON.stringify(await get(who, "/api/memory"));
assert.ok((await said(jane)).includes("Lisbon") && !(await said(jane)).includes("Kochi") && !(await said(owner)).includes("Lisbon") && !/Lisbon|Kochi/.test(await said(sam)));
assert.deepEqual(await get(jane, "/api/items"), { items: [] });
assert.equal((await send("/media/up/1/0.jpg", { cookie: jane })).status, 404);
assert.equal((await send(`/media/${encodeURIComponent("../../")}media/up/1/0.jpg`, { cookie: jane })).status, 400);
await post(sam, "/api/memory", { forget_all: true });
assert.ok((await said(owner)).includes("Kochi") && (await said(jane)).includes("Lisbon"));

// ---------- their agents ----------
const agent = await post(jane, "/api/agents", { name: "Jane's Claude", scopes: ["read", "write"] }), ownAgent = await post(owner, "/api/agents", { name: "Mine", scopes: ["read"] });
assert.deepEqual([(await get(jane, "/api/agents")).agents.map((a) => a.name), (await get(owner, "/api/agents")).agents.map((a) => a.name), (await get(sam, "/api/agents")).agents], [["Jane's Claude"], ["Mine"], []]);
await post(jane, "/api/agents", { revoke: ownAgent.id });
const recall = async (t, query) => JSON.stringify(await (await send("/mcp", { method: "POST", headers: { authorization: `Bearer ${t}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "recall", arguments: { query } } }) })).json());
assert.match(await recall(agent.token, "live"), /Lisbon/);
assert.doesNotMatch(await recall(agent.token, "live"), /Kochi/);
assert.match(await recall(ownAgent.token, "live"), /Kochi/); // still there, too
// An agent that signs in by itself gets the library of whoever allowed it
const { createHash } = await import("node:crypto"), verifier = "v".repeat(43), back = "https://app.example/back";
const client = (await (await send("/oauth/register", { method: "POST", body: JSON.stringify({ client_name: "App", redirect_uris: [back] }) })).json()).client_id;
const allowed = await send("/oauth/authorize", { cookie: jane, ...form({ client_id: client, redirect_uri: back, response_type: "code", code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url"), answer: "allow" }) });
const code = new URL(allowed.headers.get("location")).searchParams.get("code");
let signed = await (await send("/oauth/token", form({ grant_type: "authorization_code", code, client_id: client, code_verifier: verifier }))).json();
assert.match(await recall(signed.access_token, "live"), /Lisbon/);
signed = await (await send("/oauth/token", form({ grant_type: "refresh_token", refresh_token: signed.refresh_token, client_id: client }))).json();
assert.match(await recall(signed.access_token, "live"), /Lisbon/);

// ---------- their Notion ----------
await post(jane, "/api/agents", { notion: "ntn_x" });
assert.deepEqual(env.MEDIA.json(`people/${janeId}/config/notion.json`), { token: "ntn_x" });
assert.deepEqual([(await get(jane, "/api/agents")).sources.notion_token, (await get(sam, "/api/agents")).sources.notion_token], [true, false]);

// ---------- their syncs ----------
const started = [], before2 = globalThis.fetch;
globalThis.fetch = async (url, init) => (String(url).includes("api.github.com") ? (started.push(JSON.parse(init.body).inputs.who), new Response(null, { status: 204 })) : before2(url, init));
Object.assign(env, { GITHUB_TOKEN: "t", GITHUB_REPO: "a/b" });
const { onRequestPost: hello } = routes["/api/sync-now"];
env.MEDIA.files.set(`people/${janeId}/data/state.json`, JSON.stringify({ running: { updated_at: Date.now() / 1000 } })); // hers is running: his starts all the same
for (const who of [janeId, "", samId]) await hello({ data: { env: { ...(await libraryOf(env, who)), GITHUB_TOKEN: "t", GITHUB_REPO: "a/b" } } });
assert.deepEqual(started, ["owner", samId]);
delete env.GITHUB_TOKEN; globalThis.fetch = before2;

// ---------- an account of their own ----------
// Sam's Cloudflare: the same functions, in a Worker with its own storage. Whatever the site passes on goes there
const URL2 = "https://docsource.sams.workers.dev", KEY = "k".repeat(64);
const theirs = { KEY, WHO: samId, HOME: O, MEDIA: new FakeBucket(), DB: new FakeD1(), VECTORS: new FakeVectors(), AI };
let asked = [], heads = [];
const their = async (request) => {
  const waits = [], ctx = { request, env: theirs, data: {}, waitUntil: (p) => waits.push(p) };
  const res = await gate({ ...ctx, next: async (r) => {
    ctx.request = r || request;
    const at = new URL(ctx.request.url).pathname, m = routes[at], verb = r.method[0] + r.method.slice(1).toLowerCase();
    asked.push(at);
    if (at.startsWith("/media/")) return media.onRequestGet({ ...ctx, params: { path: at.slice(7).split("/") } });
    return m ? (m[`onRequest${verb}`] || m.onRequest)(ctx) : new Response("nothing", { status: 404 });
  } });
  await Promise.all(waits);
  return res;
};
const cf = { "/accounts": [{ id: "a".repeat(32) }], "/tokens/verify": { id: "tokenid" }, "/r2/buckets": {}, "/d1/database": [], "/vectorize/v2/indexes": [], "/workers/scripts": [] };
let refuse = {}, runs = [];
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init), url = new URL(request.url);
  if (url.origin === URL2) { heads.push(request.headers); return their(request); }
  if (url.origin === O) return send(url.pathname, { method: request.method, headers: Object.fromEntries(request.headers), body: request.method === "GET" ? undefined : await request.text() });
  if (url.hostname === "api.github.com") { runs.push([url.pathname.split("/").at(-2), (await request.json()).inputs.who]); return new Response(null, { status: 204 }); }
  if (url.hostname === "api.cloudflare.com") {
    const end = Object.keys(cf).filter((k) => url.pathname.endsWith(k)).sort((a, b) => b.length - a.length)[0];
    return refuse[end] ? Response.json({ success: false, errors: [{ code: refuse[end] }] }, { status: 403 }) : Response.json({ success: true, result: cf[end] });
  }
  return before2(input, init);
};
Object.assign(env, { GITHUB_TOKEN: "t", GITHUB_REPO: "a/b" });
const wants = (body, who = sam) => post(who, "/api/cloud", body), TOKEN = "cfat_".padEnd(45, "x");
assert.equal((await wants({ token: "nope" })).error, "That doesn't look like a Cloudflare token. Copy the whole of it");
refuse = { "/r2/buckets": 10042 };
assert.match((await wants({ token: TOKEN })).error, /Storage isn't switched on yet/);
refuse = { "/vectorize/v2/indexes": 10000 };
assert.match((await wants({ token: TOKEN })).error, /can't use Vectorize\. Edit it/);
refuse = { "/accounts": 9109 };
assert.equal((await wants({ token: TOKEN })).need, "account");
refuse = {};
assert.match((await wants({ modal: "ak-aaaaaaaaaaaa as-bbbbbbbbbbbb" })).error, /Connect Cloudflare first/);
assert.deepEqual(runs, []);
const begun = await wants({ token: TOKEN });
assert.equal(begun.cloudflare.state, "setting up");
assert.ok(!JSON.stringify(begun).includes(TOKEN));
assert.deepEqual(runs, [["connect.yml", samId]]);
assert.equal((await wants({ token: TOKEN }, owner)).error, "The owner's plan is this site's own");
assert.equal((await get(jane, "/api/cloud")).cloudflare.state, "none");

// While it moves, nothing can change. Then everything of Sam's is there, and nothing more is written with the owner
const at = `auth/cloud/${samId}.json`, mark = (o) => env.MEDIA.files.set(at, JSON.stringify({ ...env.MEDIA.json(at), ...o }));
await post(sam, "/api/memory", { add: "Sam likes tea" });
mark({ moving: true });
assert.equal((await send("/api/override", { method: "POST", cookie: sam, body: "{}" })).status, 503);
assert.equal((await send("/share?url=https://a.example/", { cookie: sam })).status, 503);
assert.equal((await send("/api/meta", { cookie: sam })).status, 200);
const moved = await syncAs(samId, "memories");
mark({ moving: false, live: true, state: "ready", url: URL2, key: KEY });
await syncAs(samId, "memories", { put: moved });
const mineNow = mine(), rootNow = () => JSON.stringify([...env.MEDIA.files].filter(([k]) => k.startsWith(`people/${samId}/`)).sort()), sams2 = rootNow();
await fill(samId, "samsnewword");
assert.equal((await get(sam, "/api/find?words=samsnewword")).ids.length, 1);
assert.equal((await get(jane, "/api/find?words=samsnewword")).ids.length + (await get(owner, "/api/find?words=samsnewword")).ids.length, 0);
await post(sam, "/api/add", (() => { const f = new FormData(); f.append("doc", new File(["PHOTO"], "cat.jpg", { type: "image/jpeg" })); return f; })());
assert.ok([...theirs.MEDIA.files.keys()].some((k) => k.startsWith("docs-files/")));
assert.deepEqual(runs.at(-1), ["sync.yml", samId]); // through the site: their Worker can't start one itself
assert.match(await said(sam), /likes tea/);
await post(sam, "/api/memory", { add: "Sam likes coffee" });
assert.deepEqual((await get(sam, "/api/meta")).me, { owner: false, email: "sam@work.example", own: true });
theirs.MEDIA.files.set("media/x/9/0.jpg", "SAMS");
assert.equal(await (await send("/media/x/9/0.jpg", { cookie: sam })).text(), "SAMS");
assert.equal((await send("/media/x/9/0.jpg", { cookie: jane })).status, 404);
assert.deepEqual([mine(), rootNow()], [mineNow, sams2], "it's all in their own account");
// Their agents still come in at the site, and Notion's token is kept with their library
const samsAgent = await post(sam, "/api/agents", { name: "Sam’s Claude", scopes: ["read", "write"] });
assert.match(await recall(samsAgent.token, "likes"), /coffee/);
assert.doesNotMatch(await recall(agent.token, "likes"), /coffee/);
assert.deepEqual((await get(sam, "/api/agents")).agents.map((a) => a.name), ["Sam’s Claude"]);
assert.equal((await get(sam, "/api/agents")).address, `${O}/mcp`);
await post(sam, "/api/agents", { notion: "ntn_sam" });
assert.deepEqual([theirs.MEDIA.json("config/notion.json"), (await get(sam, "/api/agents")).sources.notion_token], [{ token: "ntn_sam" }, true]);
// Their Worker answers the site, or someone with proof in its storage, and nobody else
asked = [];
const pass = (o) => ({ "x-docsource-site": encodeURIComponent(JSON.stringify(o)) });
for (const headers of [{}, pass({ key: "x".repeat(64), who: samId }), pass({ key: KEY, who: janeId }), { "x-docsource-site": "%%%" }, { cookie: owner }]) assert.equal((await their(new Request(`${URL2}/api/meta`, { headers }))).status, 404);
assert.deepEqual(asked, []);
const door = (key) => their(new Request(`${URL2}/api/search-sync`, { method: "POST", headers: { "x-docsource-key": key }, body: JSON.stringify({ op: "memories" }) }));
assert.equal((await door("b".repeat(64))).status, 403);
theirs.MEDIA.files.set(`auth/sort-ai/${"b".repeat(64)}.json`, "{}");
assert.equal((await door("b".repeat(64))).status, 200);
for (const [w, k] of [[samId, "x"], [janeId, KEY], ["", KEY]]) assert.equal((await send("/api/start", { method: "POST", headers: { "x-docsource-who": w, "x-docsource-key": k } })).status, 403);
assert.ok(heads.length > 5 && heads.every((h) => !h.has("cookie") && !h.has("authorization")), "what signs them in here stays here");
// Another account can't take over a library, and Modal comes after
cf["/accounts"] = [{ id: "b".repeat(32) }];
assert.match((await wants({ token: TOKEN })).error, /another Cloudflare account/);
assert.equal((await wants({ modal: "modal token set --token-id ak-aaaaaaaaaaaa --token-secret as-bbbbbbbbbbbb" })).modal.state, "setting up");
assert.deepEqual(runs.at(-1), ["connect.yml", samId]);
await post(owner, "/api/people", { remove: samId });
assert.equal((await send("/api/items", { cookie: sam })).status, 401);
await post(owner, "/api/people", { add: "sam@work.example" });
delete env.GITHUB_TOKEN; globalThis.fetch = before2;

// ---------- leaving, and coming back to the same library ----------
await post(owner, "/api/people", { remove: janeId });
assert.equal((await send("/api/items", { cookie: jane })).status, 401);
assert.equal((await google("janedoe@gmail.com")).status, 401);
assert.equal((await send("/mcp", { method: "POST", headers: { authorization: `Bearer ${agent.token}` }, body: "{}" })).status, 401);
assert.equal(await libraryOf(env, janeId), null);
await post(owner, "/api/people", { add: "janedoe@gmail.com" });
assert.match(await said(jane), /Lisbon/);

// The owner's own Google account opens the owner's library
assert.match((await post(owner, "/api/people", { owner: "sam@work.example" })).error, /someone you let in/);
await post(owner, "/api/people", { owner: "me@work.example" });
assert.equal(cookieOf(await google("me@work.example")), owner);
assert.ok((await send("/logout", { cookie: jane })).headers.get("clear-site-data").includes("storage"));
delete env.GOOGLE_CLIENT_ID; // before it's set up, it's as it always was
assert.doesNotMatch(await (await send("/")).text(), /Google/);
assert.equal((await send("/login", form({ id_token: token({ email: "me@work.example" }) }))).status, 401);
console.log("people ok");
