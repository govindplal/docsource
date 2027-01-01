// Someone deletes their docsource, and the doors around it: only their own library can be emptied, and only by the site.
// And what Claude Code sends
import assert from "node:assert/strict";
import { FakeBucket } from "./fakebucket.mjs";
import { FakeD1 } from "./faked1.mjs";
import { onRequest as cloud } from "../../functions/api/cloud.js";
import { onRequestPost as erase } from "../../functions/api/erase.js";
import { onRequest as heard } from "../../functions/api/heard.js";
import { createToken } from "../../lib/agents.js";
import { personOf } from "../../lib/people.js";

const WHO = "abcd1234", URL_ = "https://docsource.theirs.workers.dev";
const theirs = { MEDIA: new FakeBucket(Object.fromEntries(Array.from({ length: 1500 }, (_, i) => [`media/${i}`, "x"]))), KEY: "k", WHO, CHECKED: true };
const site = { MEDIA: new FakeBucket({ "data/index.json": "{}", "auth/people.json": { owner: "me@x.com", people: { [WHO]: { email: "her@x.com" }, ffff0000: { email: "other@x.com" } } },
  [`auth/cloud/${WHO}.json`]: { account: "acc", token: "secret", url: URL_, key: "k", live: true, state: "ready" } }), DB: new FakeD1() };
await createToken({ ...site, WHO, ROOT: site }, "Claude", ["read"]);
await createToken(site, "Mine", ["read"]);

const asked = [], real = globalThis.fetch;
let broken = true;
globalThis.fetch = async (url, init = {}) => {
  if (url instanceof Request) return url.url === `${URL_}/api/erase` ? erase({ data: { env: theirs } }) : assert.fail(url.url);
  asked.push(`${init.method || "GET"} ${String(url).split("/acc/")[1]}`);
  if (String(url).includes("name=docsource")) return Response.json({ success: true, result: [{ name: "docsource", uuid: "db1" }, { name: "docsource-other", uuid: "db2" }] });
  if (broken && String(url).includes("vectorize")) return new Response("{}", { status: 500 });
  return Response.json({}, { status: String(url).includes("scripts") ? 404 : 200 });
};
const leave = async () => { const env = await personOf(site, WHO); return (await cloud({ data: { env }, request: new Request("https://d/api/cloud", { method: "POST", headers: { origin: "https://d" }, body: '{"leave":true}' }) })).json(); };
assert.deepEqual(await leave(), { left: false });
assert.equal((await personOf(site, WHO)).REMOTE, null); // closed at once, so nothing new comes in
for (let i = 0; i < 2; i++) assert.deepEqual(await leave(), { left: false });
assert.equal(theirs.MEDIA.files.size, 0);
assert.match((await leave()).error, /vectorize/); // stops, and goes on from there
broken = false;
assert.deepEqual(await leave(), { left: true });
assert.ok(asked.includes("DELETE d1/database/db1") && asked.includes("DELETE r2/buckets/docsource") && !asked.some((a) => a.includes("db2")));
assert.deepEqual(site.MEDIA.json("auth/people.json"), { owner: "me@x.com", people: { ffff0000: { email: "other@x.com" } } });
assert.deepEqual([...site.MEDIA.files.keys()].filter((k) => k.startsWith("auth/")).map((k) => k.split("/")[1]), ["people.json", "agents"]); // only the owner's token is left
globalThis.fetch = real;

// Someone who connected the owner's own Cloudflare account: the same names, so it's the owner's library behind them
const shared = { ...site, KEY: "k", WHO, CHECKED: true };
await site.MEDIA.put("auth/people.json", JSON.stringify({ people: { [WHO]: { email: "her@x.com" } } }));
await site.MEDIA.put(`auth/cloud/${WHO}.json`, JSON.stringify({ account: "acc", token: "secret", url: URL_, key: "k", live: true, state: "ready" }));
const before = site.MEDIA.files.size;
globalThis.fetch = async (url) => (url instanceof Request ? erase({ data: { env: shared } }) : assert.fail(`nothing may be deleted: ${url}`));
assert.match((await leave()).error, /nothing was deleted/);
assert.equal(site.MEDIA.files.size, before);
assert.equal(site.MEDIA.json(`auth/cloud/${WHO}.json`).live, true); // and theirs opens as it did
globalThis.fetch = real;

// The owner's can't be emptied, whoever asks, and the owner has no such button to press
assert.equal((await erase({ data: { env: site } })).status, 404);
assert.equal((await erase({ data: { env: { ...theirs, CHECKED: undefined } } })).status, 404);
assert.equal((await cloud({ data: { env: site }, request: new Request("https://d/api/cloud", { method: "POST", headers: { origin: "https://d" }, body: '{"leave":true}' }) })).status, 403);
assert.ok(site.MEDIA.files.has("data/index.json"));

// Claude Code: what you type is kept until it's thought over, and its token opens nothing else
const waits = [], { token } = await createToken(site, "Claude Code", ["hear"]);
const say = async (body, t = token) => { const r = await heard({ data: { env: site }, request: new Request("https://d/api/heard", { method: "POST", headers: { authorization: `Bearer ${t}` }, body: JSON.stringify(body) }), waitUntil: (p) => waits.push(p) }); await Promise.all(waits); return r; };
assert.equal((await say({ prompt: "I decided we ship on Friday. Fix the tests", cwd: "/home/me/bakery/" })).status, 204);
assert.equal((await say({ prompt: "password: hunter2 is what I use", cwd: "C:\\code\\bakery" })).status, 204);
assert.equal((await say({ prompt: "hello" }, (await createToken(site, "Reader", ["read"])).token)).status, 401);
assert.deepEqual((await site.DB.prepare("SELECT text, by, project, lasts FROM memories").all()).results, [{ text: "I decided we ship on Friday.", by: "Claude Code", project: "bakery", lasts: "heard" }]);
assert.equal((await site.DB.prepare("SELECT COUNT(*) AS n FROM signs WHERE kind = 'code' AND what = 'bakery'").first()).n, 2);
console.log("leave ok");
