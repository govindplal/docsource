// What you're working on, the saves that fit and what you said you'd do, with a stand-in for the AI
import assert from "node:assert/strict";
import { FakeBucket } from "./fakebucket.mjs";
import { FakeD1 } from "./faked1.mjs";
import { onRequestGet, onRequestPost } from "../../functions/api/doing.js";
import { night, sign, working } from "../../lib/doing.js";
import { remember, summary } from "../../lib/memory.js";
import { note, ring } from "../../lib/push.js";
import { callTool } from "../../lib/tools.js";

const DAY = 86400e3, TODAY = Date.parse("2027-01-04T00:10:00Z"); // a Monday
let answers = [], asked = [];
const env = { MEDIA: new FakeBucket({ "data/code.json": { commits: [{ repo: "bakery", message: "Checkout page works", at: TODAY / 1000 - 3600 }] } }), DB: new FakeD1(), AI: { async run(model, input) {
  if (!input.chat_template_kwargs) return {};
  asked.push(input.messages[1].content);
  const a = answers.shift();
  if (a instanceof Error) throw a;
  assert.ok(a, `nobody expected: ${input.messages[1].content.slice(0, 200)}`);
  return { choices: [{ message: { content: JSON.stringify(a) } }] };
} } };
const all = async (now) => { let n = 0; while ((await night(env, now)).more) n++; return n; };
const numberOf = (text, i = -1) => Number(asked.at(i).split("\n").find((l) => l.includes(text)).split(".")[0]);
const post = async (body) => (await onRequestPost({ data: { env }, request: new Request("https://d/api/doing", { method: "POST", body: JSON.stringify(body) }) }));
const save = (seq, id, title, more = {}) => env.DB.prepare("INSERT INTO posts (seq, id, platform, card, category, saved_at, visible, about) VALUES (?1, ?2, ?3, ?4, 'Shops', ?5, 1, ?6)")
  .bind(seq, id, id.split(":")[0], JSON.stringify({ title, summary: `All about ${title}`, url: "https://x.com/1", ...more }), TODAY / 1000 - seq * 86400, title).run();
for (const [seq, id, title] of [[1, "x:1", "Getting first orders for a small shop"], [2, "x:2", "Photos that sell bread"], [3, "ig:3", "First orders from neighbours"], [4, "x:4", "First orders by email"]]) {
  await save(seq, id, title);
  await env.DB.prepare("INSERT INTO passages (rowid, post_id, kind, media, start, text) VALUES (?1, ?2, 'caption', NULL, NULL, ?3)").bind(seq * 1000, id, title).run();
}

// Saves alone never say what someone's working on: the AI isn't even asked
await all(TODAY - 3 * DAY);
assert.equal(asked.length, 0);
assert.deepEqual((await working(env, TODAY)).doing, []);

await remember(env, [{ text: "Will put the bakery's website online on Saturday", project: "bakery", at: "2027-01-01" }, { text: "Decided the bakery takes orders by email", project: "bakery", at: "2027-01-02" }], "Claude");
await sign(env, "code", "bakery", TODAY - DAY);
answers = [{ doing: [
  { what: "getting the bakery's website ready to launch.", because: [1, 2, 2], searches: ["first orders small shop that bakes bread"], same_as: 0 },
  { what: "learning about shops", because: [99], searches: ["shops"], same_as: 0 }] }, // no real reasons: dropped
{ add: [{ n: 2, text: "Put the bakery's website online" }, { n: 50, text: "Made up" }], close: [] },
{ picks: [{ n: 1, why: "How a small shop got its first ten orders." }, { n: 1, why: "Again" }, { n: 40, why: "Made up" }] }];
assert.equal(await all(TODAY), 3);
assert.equal(await all(TODAY + 3600e3), 0); // once a day
let { doing, said } = await working(env, TODAY);
assert.deepEqual(doing.map((d) => d.what), ["getting the bakery's website ready to launch"]);
assert.equal(doing[0].saves.length, 1);
assert.equal(doing[0].saves[0].why, "How a small shop got its first ten orders");
assert.deepEqual(said.map((s) => [s.text, s.state]), [["Put the bakery's website online", "open"]]);
assert.match(asked.at(-1), /WHAT THEY SAID ABOUT IT BEFORE\n.*bakery/);
assert.deepEqual(JSON.parse((await env.DB.prepare("SELECT searches FROM doing").first()).searches), ["first orders small shop"]); // a sentence finds nothing
assert.match(asked.at(-3), /Worked with Claude Code in bakery: 1 message/);
assert.match(asked.at(-3), /Changed the code of bakery: Checkout page works/);
assert.match(await summary(env), /These days they're.*\n- getting the bakery's website/);
const used = async (scopes) => JSON.parse((await callTool({ env, origin: "https://d", conn: { scopes }, by: "x" }, { name: "working_on", arguments: {} })).result.content[0].text);
assert.match((await used(["read"])).working_on[0].saves_that_fit[0].link, /^https:\/\/d\/#p\//);

// A save you opened isn't picked again, and one shown on three days gives up its place
const first = doing[0].saves[0].id;
await post({ open: first });
assert.deepEqual((await working(env, TODAY)).opened, [first]);
for (const d of [0, 1, 2]) await sign(env, "saw", "ig:3", TODAY + d * DAY);
// Planning it again isn't doing it, and a promise can't prove itself or be proved by something older
await remember(env, [{ text: "Is still planning the launch", project: "bakery", at: "2027-01-05" }], "Claude");
answers = [{ doing: [{ what: "the bakery's website", because: [1, 2], searches: ["first orders"], same_as: 1 }] },
  () => null, { picks: [] }];
answers[1] = { add: [], close: [{ open: 1, how: "done", by: 0 }] };
const wasId = doing[0].id, run = env.AI.run;
env.AI.run = async (m, input) => { // say the promise's own line is the proof, once its number is known
  if (/^You keep track/.test(input.messages?.[0].content)) answers[0].close[0].by = Number(input.messages[1].content.split("\n").find((l) => l.includes("Will put")).split(".")[0]);
  return run(m, input);
};
await all(TODAY + 3 * DAY);
env.AI.run = run;
({ doing, said } = await working(env, TODAY + 3 * DAY));
assert.equal(doing[0].id, wasId); // the same thing, a step further
assert.equal(doing[0].what, "working on the bakery's website"); // it has to end a sentence
assert.equal(said[0].state, "open");
assert.ok(!asked.at(-1).includes("neighbours") && asked.at(-1).includes("by email"), asked.at(-1));
assert.deepEqual(doing[0].saves, []); // nothing fits, and that's fine

// Nothing fits: once more with other words, that come from what the library has, and then it stops for the day
await env.DB.prepare("UPDATE posts SET card = json_set(card, '$.tags', json('[\"Bread\", \"photos\"]')) WHERE id = 'x:2'").run();
await env.MEDIA.put("data/groups.json", JSON.stringify({ "x:4": "Archive" }));
answers = [{ doing: [{ what: "the bakery's website", because: [1, 2], searches: ["first orders"], same_as: 1 }] }, { add: [], close: [] },
  { picks: [], searches: ["photos sell bread that people walk in for"] }, { picks: [{ n: 1, why: "What light does to a loaf" }], searches: [] }];
assert.equal(await all(TODAY + 4 * DAY), 4);
({ doing } = await working(env, TODAY + 4 * DAY));
assert.deepEqual(doing[0].saves, [{ id: "x:2", why: "What light does to a loaf" }]);
assert.match(asked.at(-4), /TAGS\nbread, photos/);
assert.match(asked.at(-2), /TRIED\nfirst orders\n\nTAGS\nbread, photos\n\nSAVES\nNone/); // the archived one isn't offered
assert.ok(!asked.at(-1).includes("TAGS")); // no third go
assert.equal(await all(TODAY + 4 * DAY + 3600e3), 0);

// Done once a sign says so, with how it knows
await remember(env, [{ text: "Put the bakery's website online", project: "bakery", at: "2027-01-08" }], "Claude");
answers = [{ doing: [] }, { add: [], close: [{ open: 1, how: "done", by: 1 }] }];
await all(TODAY + 5 * DAY);
({ doing, said } = await working(env, TODAY + 5 * DAY));
assert.deepEqual(doing, []);
assert.deepEqual([said[0].state, said[0].proof], ["done", "Told an AI, about bakery: Put the bakery's website online"]);
await post({ said: said[0].id, state: "open" }); // you know better
assert.equal((await working(env)).said[0].state, "open");

// "Not this" isn't guessed again, even in the same words
answers = [{ doing: [{ what: "moving house", because: [1, 2], searches: ["moving"], same_as: 0 }] }, { add: [], close: [] }, { picks: [] }];
await all(TODAY + 6 * DAY);
await post({ no: (await working(env)).doing[0].id });
answers = [{ doing: [{ what: "Moving house", because: [1, 2], searches: ["moving"], same_as: 0 }] }, { add: [], close: [] }];
await all(TODAY + 7 * DAY);
assert.match(asked.at(-2), /THEY SAID THESE AREN'T IT\n- moving house/);
assert.deepEqual((await working(env)).doing, []);

// A failure waits six hours, and the allowance running out doesn't count as one
answers = [new Error("4006: you have used up your daily free allocation of neurons")];
await assert.rejects(night(env, TODAY + 8 * DAY), /4006/);
answers = [new Error("broken"), new Error("broken")];
await assert.rejects(night(env, TODAY + 8 * DAY), /broken/);
assert.equal((await night(env, TODAY + 8 * DAY)).reason, "it failed a while ago");

// Mondays: each device once, in its own morning, and only when something fits
const sent = [], real = globalThis.fetch;
globalThis.fetch = async (url, init) => { sent.push([url, init]); return new Response(null, { status: url.includes("gone") ? 410 : 201 }); };
const { key } = await (await onRequestGet({ data: { env }, request: new Request("https://d/api/doing") })).json();
assert.equal(Buffer.from(key, "base64url").length, 65);
assert.equal((await post({ ring: { endpoint: "https://evil.example/x" }, zone: "Asia/Kolkata" })).status, 400);
for (const [end, zone] of [["a", "Asia/Kolkata"], ["gone", "Asia/Kolkata"], ["b", "America/New_York"]]) assert.equal((await post({ ring: { endpoint: `https://fcm.googleapis.com/fcm/send/${end}` }, zone })).status, 200);
const monday = Date.parse("2027-01-11T03:00:00Z"); // 08:30 in Kolkata, still Sunday in New York
assert.equal(await ring(env, monday), null); // nothing fits
env.MEDIA.store?.delete?.("config/push.json");
await env.DB.prepare("UPDATE doing SET state = 'now', saves = ?1 WHERE what = 'moving house'").bind(JSON.stringify([{ id: "x:1", why: "Boxes" }])).run();
assert.equal(await ring(env, monday + 3600e3), null); // it had its turn this Monday
assert.equal(await ring(env, monday + 7 * DAY), "week");
assert.deepEqual(sent.map(([u]) => u.split("/").pop()).sort(), ["a", "gone"]);
assert.match(sent[0][1].headers.authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
assert.equal(sent[0][1].body, undefined); // nothing private goes with it
assert.deepEqual(await note(env), { title: "While you're moving house", body: "Boxes", url: "/" });
assert.equal(await ring(env, monday + 7 * DAY + 3600e3), null);
assert.equal(await ring(env, monday + 7 * DAY + 11 * 3600e3), "week"); // morning in New York, and the one that's gone isn't asked again
assert.equal(sent.length, 3);

// For the owner, once, when the sync has stopped
await env.MEDIA.put("data/state.json", JSON.stringify({ last_run: { finished_at: (monday + 8 * DAY) / 1000 } }));
assert.equal(await ring(env, monday + 8 * DAY + 5 * 3600e3), null);
assert.equal(await ring(env, monday + 8 * DAY + 7 * 3600e3), "stopped");
assert.equal(await ring(env, monday + 8 * DAY + 8 * 3600e3), null);
assert.match((await note(env)).title, /stopped syncing/);
globalThis.fetch = real;
console.log("doing ok");
