// The chat's own AI, with a stand-in for the model: what it's told, what it may use, and what comes out
import assert from "node:assert/strict";
import { FakeBucket } from "./fakebucket.mjs";
import { FakeD1 } from "./faked1.mjs";
import { onRequestGet, onRequestPost } from "../../functions/api/chat.js";
import { onRequestGet as findGet } from "../../functions/api/find.js";
import { Links } from "../../lib/ask.js";
import { about, words } from "../../lib/search-index.js";

const O = "https://docsource.example", ID = "11111111-2222-4333-8444-555555555555";
let script = [], seen = [];
const sse = (events) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n").body;
const says = (...parts) => sse([...parts.map((content) => ({ choices: [{ delta: { content } }] }))]);
const wants = (name, args) => { const a = JSON.stringify(args); return sse([
  { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name, arguments: a.slice(0, 5) } }] } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: a.slice(5) } }] } }] }]); };
const AI = { async run(model, input) { if (!input.stream) return {}; seen.push(structuredClone(input)); const next = script.shift(); if (next instanceof Error) throw next; return next; } };
const env = { MEDIA: new FakeBucket({}), DB: new FakeD1(), AI };
await words(env, [["x:1", "Pricing your first product"], ["x:2", "The price was too high"], ["ig:a", "Kayees biriyani"]].map(([id, t]) => ({ id, platform: id.split(":")[0], passages: [["caption", "", null, t]] })));
await about(env, [["x:1", "Pricing [guide]"], ["x:2", "Too high"], ["ig:a", "Kayees"]].map(([id, title], i) => ({ id, platform: id.split(":")[0], category: "Business", saved_at: 1766000000 + i, visible: true, card: { title, url: "https://elsewhere.example/secret" } })));
const say = async (message, more = {}) => {
  const waits = [];
  const r = await onRequestPost({ data: { env }, waitUntil: (p) => waits.push(p), request: new Request(`${O}/api/chat`, { method: "POST", body: JSON.stringify({ id: ID, message, zone: "Asia/Kolkata", ...more }) }) });
  const events = (await r.text()).trim().split("\n").map((l) => JSON.parse(l));
  await Promise.all(waits);
  return { events, text: events.filter((e) => e.t === "text").map((e) => e.v).join(""), of: (t) => events.find((e) => e.t === t) };
};

// Counted by the database, answered in words, and the saves behind the number come along
script = [wants("count", { words: "pricing" }), says("**1** save has the word", " “pricing”, 2 with any form of it")];
let a = await say("How many of my saves mention pricing");
assert.equal(a.text, "**1** save has the word “pricing”, 2 with any form of it");
assert.deepEqual(JSON.parse(seen[1].messages.at(-1).content), { result: "1 saves have the exact word or phrase pricing. Counting other forms of it too (such as plurals), it's 2" });
assert.deepEqual(a.of("found").v, [{ n: 2, show: "words=pricing" }, { n: 1, show: "words=pricing&exactly=1" }]);
assert.equal(a.of("doing").v, "Counting");
assert.ok(!seen[0].tools.some((t) => ["tag", "move_to_bin", "save_link"].includes(t.function.name)), "nothing that changes things unless they ask");
const shows = async (q) => (await (await findGet({ data: { env }, request: new Request(`${O}/api/find?${q}`) })).json()).ids;
assert.deepEqual(await shows("words=pricing"), ["x:2", "x:1"]);
assert.deepEqual(await shows("words=pricing&exactly=1"), ["x:1"]);

// Saves are numbers to it, never ids or outside links; its [title](number) comes out as a real link, in pieces or not
script = [wants("recent", { words: "price" }), says("See [Pri", "cing guide](", "2) and [bad](https://evil.example/x) or [9](9), [1]", " too")];
a = await say("Which are about price?");
const told = seen.at(-1).messages.at(-1).content;
assert.ok(!/x:1|https?:/.test(told), told);
assert.equal(a.text, `See [Pricing guide](${O}/#p/x%3A1) and bad or 9, [Too high](${O}/#p/x%3A2) too`);
script = [wants("search", { query: "price" }), says("**Pricing guide** (1) and the other (2), not (7)")];
assert.equal((await say("Find price")).of("all").v, `[Pricing guide](${O}/#p/x%3A1) and the other ([Too high](${O}/#p/x%3A2)), not (7)`);
// A full list that isn't says so
script = [wants("recent", { words: "price" }), says("[A](1)")];
assert.match((await say("List all about price")).text, /That's 1 of the 2 that fit/);
// The next message shows it the earlier answer in numbers again
script = [wants("count", { words: "price guide" }), says("0")];
await say("How many about a price guide?");
assert.match(seen.at(-1).messages.at(-1).content, /isn't a count of the phrase/);
script = [says("Yes")];
await say("The first one?");
assert.match(seen.at(-1).messages.find((m) => m.content?.startsWith("See ")).content, /\[Pricing guide\]\(1\)/);

script = [wants("recent", { words: "price", limit: 1 }), wants("recent", { words: "price", limit: 1, offset: 1 }), says("[A](1), [B](2)")];
assert.doesNotMatch((await say("List all about price")).text, /that fit/); // all of them, over two pages
script = [wants("recent", {}), says("[A](1)")];
assert.match((await say("List all my saves")).text, /1 of the 3 that fit$/); // nothing to show them by, so no button

// Several at once, all under the same index, as Gemma gives them; and arguments it got wrong don't end the answer
const one = (id, words) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name: "count", arguments: JSON.stringify({ words }) } }] } }] });
script = [sse([one("a", "price"), one("b", "biriyani"), { choices: [{ delta: { tool_calls: [{ index: 0, id: "c", function: { name: "count", arguments: '{"words": ' } }] } }] }]), says("2 and 1")];
a = await say("How many mention price, and how many biriyani?");
assert.equal(a.text, "2 and 1");
assert.deepEqual(seen.at(-1).messages.slice(-3).map((m) => m.content.slice(0, 11)), ['{"result":"', '{"result":"', "Those argum"]);
assert.ok(seen.at(-1).messages.at(-4).tool_calls.every((c) => JSON.parse(c.function.arguments)));

// Changing things only when the message asks for it, with real ids underneath
script = [wants("tag", { ids: ["1"], add: ["money"] }), says("Tagged")];
a = await say("Tag this money", { about: { id: "x:1", title: "Pricing" } });
assert.equal(a.of("done").changed, true);
assert.deepEqual(env.MEDIA.json("data/tags.json")["x:1"].add, ["money"]);
script = [wants("tag", { ids: ["1"], add: ["hacked"] }), says("No")];
a = await say("What does this say?", { about: { id: "x:1", title: "Pricing" } });
assert.equal(a.of("done").changed, false);
assert.deepEqual(env.MEDIA.json("data/tags.json")["x:1"].add, ["money"]);

// "Yes" to its own offer counts as asking; out of nowhere it doesn't
script = [says("Want me to tag them?")];
await say("Which are about price?");
script = [says("Done"), says("Hello")];
await say("yes please");
assert.ok(seen.at(-1).tools.some((t) => t.function.name === "tag"));
assert.ok(!seen.at(-1).tools.some((t) => ["remember", "forget"].includes(t.function.name)), "tagging doesn't open the memory");
await say("Yes");
assert.ok(!seen.at(-1).tools.some((t) => t.function.name === "tag"));

// Kept with who answered, and used up for today says so
const chat = await (await onRequestGet({ data: { env }, request: new Request(`${O}/api/chat?id=${ID}`) })).json();
assert.deepEqual(chat.messages.slice(0, 2).map((m) => m.by), ["you", "docsource"]);
assert.equal(chat.messages[1].found.length, 2);
script = [new Error("4006: you have used up your daily free allocation of 10,000 neurons")];
a = await say("And now?");
assert.equal(a.of("error").kind, "free");
assert.ok(a.of("error").until > Date.now());
script = Array.from({ length: 9 }, () => wants("lists", {}));
assert.equal((await say("Loop")).of("error").kind, "other"); // it never goes on for ever
assert.equal(script.length, 2);

const l = new Links({ id: () => null, titles: new Map(), url: () => "" });
assert.equal(["a [b", "] c", " [d"].map((t) => l.add(t)).join("|") + "|" + l.end(), "a |[b] c| |[d");
console.log("ask ok");
