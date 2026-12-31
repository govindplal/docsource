// The landing page, its waitlist, and who sees which front door
import assert from "node:assert/strict";
import { FakeBucket } from "./fakebucket.mjs";
import { onRequest as gate } from "../../functions/_middleware.js";
import { onRequestPost as waitlist } from "../../functions/api/waitlist.js";
import { onRequest as people } from "../../functions/api/people.js";

const O = "https://docsource.example";
const env = { SITE_PASSWORD: "test-only", GITHUB_REPO: "govindplal/docsource", MEDIA: new FakeBucket({}),
  ASSETS: { fetch: async (u) => new Response(`asset ${new URL(u).pathname}`) } };
const routes = { "/api/waitlist": waitlist, "/api/people": people };
const send = async (path, { cookie, ...init } = {}, on = env) => {
  const request = new Request(O + path, { redirect: "manual", ...init, headers: { ...init.headers, ...(cookie ? { cookie } : {}) } });
  const ctx = { request, env: on, data: {}, waitUntil: () => {} };
  return gate({ ...ctx, next: () => routes[new URL(request.url).pathname]?.(ctx) ?? new Response(`file ${new URL(request.url).pathname}`) });
};
const post = (body, headers = {}) => ({ method: "POST", body: JSON.stringify(body), headers: { origin: O, "content-type": "application/json", ...headers } });
const text = async (path, init, on) => (await send(path, init, on)).text();

// Someone new gets the landing page. On the way to something in the library, or at /login, the sign-in
assert.equal(await text("/"), "asset /landing");
assert.equal((await send("/")).headers.get("x-robots-tag"), null); // it can be found
for (const path of ["/landing", "/landing.css", "/landing.js", "/theme.js", "/landing/earth.webp"]) assert.equal(await text(path), `file ${path}`);
for (const path of ["/login", "/?view=bin", "/connect", "/landing.map", "/landingx", "/theme.jsx", "/app.js", "/index.html"]) assert.match(await text(path), /Password[\s\S]*Join the waitlist/, path);
assert.match(await text("/login"), /name="next" value="\/"/);
assert.equal((await send("/api/people")).status, 401);

// A copy someone runs for themselves opens as it always did, and has no waitlist
const copy = { ...env, GITHUB_REPO: "someone/docsource", MEDIA: new FakeBucket({}) };
assert.match(await text("/", {}, copy), /Password/);
assert.doesNotMatch(await text("/", {}, copy), /waitlist/i);
assert.equal((await send("/api/waitlist", post({ email: "a@b.example" }), copy)).status, 401);
assert.match(await text("/landing", {}, copy), /Password/);

// Joining: twice changes nothing, and nobody can tell who's on it
let r = await send("/api/waitlist", post({ email: " Jane.Doe@gmail.com " }));
const first = await r.json();
assert.ok(r.ok && /on the list/.test(first.said));
assert.deepEqual(await (await send("/api/waitlist", post({ email: "janedoe@gmail.com" }))).json(), first);
const files = () => [...env.MEDIA.files.keys()].filter((k) => k.startsWith("auth/waitlist/"));
assert.equal(files().length, 1);
assert.doesNotMatch(files()[0], /jane/i);
for (const email of ["", "nope", "a@b", "<b>@x.example", { a: 1 }]) assert.equal((await send("/api/waitlist", post({ email }))).status, 400, String(email));
assert.equal((await send("/api/waitlist", post({ email: "x@y.example" }, { origin: "https://evil.example" }))).status, 404);
assert.ok((await send("/api/waitlist", post({ email: "bot@y.example", site: "http://spam" }))).ok); // told the same, not kept
assert.equal((await send("/api/waitlist", { ...post({}), body: "{" })).status, 400);
assert.equal(files().length, 1);
// Without JavaScript: a page
r = await send("/api/waitlist", { method: "POST", body: new URLSearchParams({ email: "sam@work.example", site: "" }), headers: { origin: O } });
assert.match(await r.text(), /<h1>docsource[\s\S]*on the list/);

// Too many from one place in an hour
const kept = new Map();
globalThis.caches = { default: { match: async (k) => kept.get(k.url)?.clone(), put: async (k, v) => void kept.set(k.url, v) } };
const from = (ip, i) => send("/api/waitlist", post({ email: `p${i}@${ip}.example` }, { "cf-connecting-ip": ip }));
const seen = [];
for (let i = 0; i < 42; i++) { seen.push((await from("one", i)).status); await 0; }
assert.equal(seen.lastIndexOf(200), 39);
assert.deepEqual(seen.slice(40), [429, 429]);
assert.equal((await from("two", 0)).status, 200);
assert.ok(![...kept.keys()].some((k) => k.includes("one/")), "the address itself isn't written down");
delete globalThis.caches;

// The owner sees them, oldest first, and lets them in or takes them off
const owner = (await send("/login", { method: "POST", body: new URLSearchParams({ password: "test-only" }) })).headers.get("set-cookie").split(";")[0];
assert.equal(await text("/", { cookie: owner }), "file /");
assert.equal((await send("/login", { cookie: owner })).headers.get("location"), "/");
let list = await (await send("/api/people", { cookie: owner })).json();
assert.deepEqual(list.waiting.slice(0, 2).map((x) => x.email), ["jane.doe@gmail.com", "sam@work.example"]);
list = await (await send("/api/people", { cookie: owner, ...post({ add: "jane.doe@gmail.com" }) })).json();
assert.ok(list.people.some((p) => p.email === "jane.doe@gmail.com") && !list.waiting.some((x) => /jane/.test(x.email)));
list = await (await send("/api/people", { cookie: owner, ...post({ unwait: "sam@work.example" }) })).json();
assert.ok(!list.waiting.some((x) => /sam/.test(x.email)) && !list.people.some((p) => /sam/.test(p.email)));
assert.equal((await (await send("/api/people", { cookie: (await (async () => (await send("/login", { method: "POST", body: new URLSearchParams({ password: "test-only" }) }, copy)).headers.get("set-cookie").split(";")[0])()) }, copy)).json()).waiting, null);
console.log("waitlist tests passed");
