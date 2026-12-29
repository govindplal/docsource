// What docsource remembers about you, with a stand-in for the AI's thinking: what's kept, replaced, dropped and shown
import assert from "node:assert/strict";
import { FakeBucket } from "./fakebucket.mjs";
import { FakeD1 } from "./faked1.mjs";
import { onRequestGet, onRequestPost } from "../../functions/api/memory.js";
import { aboutYou, hear, recall, remember, summary, think as round, waiting } from "../../lib/memory.js";
import { callTool } from "../../lib/tools.js";

let answers = [], asked = [];
const env = { MEDIA: new FakeBucket({}), DB: new FakeD1(), AI: { async run(model, input) {
  if (!input.chat_template_kwargs) return {};
  asked.push(input.messages[1].content);
  const a = answers.shift();
  if (a instanceof Error) throw a;
  return { choices: [{ message: { content: JSON.stringify(a) } }] };
} } };
const post = async (body) => (await onRequestPost({ data: { env }, request: new Request("https://d/api/memory", { method: "POST", body: JSON.stringify(body) }) })).json();
const get = async (q = "") => (await onRequestGet({ data: { env }, request: new Request(`https://d/api/memory?q=${encodeURIComponent(q)}`) })).json();
const think = async (e, o) => { let r, thought = 0; do { r = await round(e, o); thought += r.thought; } while (r.more); return { ...r, thought }; };
const ago = (days) => new Date(Date.now() - days * 86400e3).toISOString().slice(0, 10);
const thing = (n, more = {}) => ({ n, keep: true, lasts: "always", until: "", replaces: [], same_as: 0, ...more });
const numberOf = (text) => Number(asked.at(-1).split("\n").find((l) => l.includes(text)).split(".")[0]);

// Kept, not twice, and never a secret
await remember(env, [{ text: "Uses npm", at: ago(30) }, { text: "Works at Acme", at: ago(30) }, "Works at Acme", { text: "Wants to start the Rust course", at: ago(29) }], "Claude");
assert.equal((await remember(env, ["works at acme"], "ChatGPT")).known_already, 1);
for (const secret of ["My key is sk-ant-abcdefghijklmnop", "password: hunter2", "Card 4111 1111 1111 1111"]) await assert.rejects(remember(env, [secret], "x"), /never remembered/);
assert.match(await summary(env), /Right now:\n- .*Works at Acme|Right now:\n- .*\n- Works at Acme/s); // before it's thought over, too

// Thought over: sorted, then a summary whose lines need real memories behind them
answers = [{ things: [thing(1), thing(2), thing(3, { lasts: "now" })], heard: [] },
  { always: [{ text: "Works at Acme and uses npm", because: [1, 2] }, { text: "Made up", because: [99] }],
    worked_out: [{ text: "Only one reason", because: [1] }, { text: "Plans more than they start", because: [1, 3, 3] }] }];
assert.deepEqual(await think(env), { thought: 3, more: false });
let you = await aboutYou(env);
assert.deepEqual(you.waiting.map((l) => l.text), ["Works at Acme and uses npm", "Plans more than they start"]);
assert.equal(await waiting(env), 2);
assert.doesNotMatch(await summary(env), /npm/); // not until it's kept
await post({ keep: [you.waiting[0].id] });
await post({ wrong: you.waiting[1].id });
assert.match(await summary(env), new RegExp(`^Always true:\\n- Works at Acme and uses npm\\n\\nRight now:\\n- Wants to start the Rust course \\(${ago(29)}\\)$`));

// Something changed: the old one stays as history, and a line that rested on it goes. A later one is never replaced by an earlier
await remember(env, [{ text: "Uses pnpm instead of npm", at: ago(5) }, { text: "Uses yarn", at: "2025-01-01" }], "Claude");
answers = [new Error("overloaded"), new Error("overloaded")];
await assert.rejects(think(env)); // nothing's lost when the AI fails, twice
assert.equal((await get()).unseen, 2);
answers = [];
const second = think(env); // the numbers are only known once it asks
await second.catch(() => {});
const [yarn, pnpm, npm] = ["Uses yarn", "Uses pnpm", "] Uses npm"].map(numberOf);
answers = [{ things: [thing(pnpm, { replaces: [npm] }), thing(yarn, { replaces: [pnpm, npm] })], heard: [] }, { always: [], worked_out: [] }];
await think(env);
assert.match(asked.at(-1), /LINES THEY SAID ARE WRONG\n- Plans more/);
you = await aboutYou(env);
assert.deepEqual(you.always, []);
const [found] = await recall(env, { query: "pnpm" });
assert.deepEqual(found.before, [`Uses npm (${ago(30)})`]);
assert.ok((await recall(env, { query: "yarn" })).length);

// What's typed in the chat: only what they say about themselves, and gone once it's thought over
await hear(env, "How many of my saves mention pricing");
await hear(env, "Which of my saves are about jobs?");
assert.equal((await get()).unseen, 0);
await hear(env, "I moved to Kochi last week. What should I see there?");
assert.equal((await recall(env, { query: "Kochi" })).length, 0);
answers = [{ things: [], heard: [{ n: 1, text: "Moved to Kochi in December 2026", project: "", lasts: "always", until: "", replaces: [], same_as: 0 }] }, { always: [], worked_out: [] }];
await think(env);
assert.match(asked.at(-2), /HEARD\n1\. \[.*\] I moved to Kochi last week\.$/m);
assert.deepEqual((await recall(env, { query: "Kochi" })).map((m) => m.text), ["Moved to Kochi in December 2026"]);

// It ends on its day, and saying it again doesn't keep it twice
await remember(env, [{ text: "In Goa this week", until: ago(1) }, "Lives in Kochi now"], "Claude");
answers = [];
await think(env).catch(() => {});
const [goa, lives, moved] = ["In Goa", "Lives in Kochi", "Moved to Kochi"].map(numberOf);
answers = [{ things: [thing(goa, { lasts: "now" }), thing(lives, { same_as: moved })], heard: [] }, { always: [], worked_out: [] }];
await think(env);
assert.doesNotMatch(await summary(env), /Goa/);
assert.equal((await recall(env, { query: "Goa" }))[0].over_since, ago(1));
assert.equal((await recall(env, { query: "Kochi" })).length, 1);

// The summary is looked at again when that failed, though nothing's new
await remember(env, ["Plays the violin"], "Claude");
answers = [{ things: [thing(1)], heard: [] }];
await think(env).catch(() => {});
assert.equal((await get()).unseen, 0);
answers = [{ always: [{ text: "Plays the violin", because: [1] }], worked_out: [] }];
await think(env);
assert.ok((await aboutYou(env)).waiting.some((l) => l.text === "Plays the violin"));

// Quiet first: not while you're still talking
await remember(env, ["Likes short answers"], "Claude");
assert.match((await think(env, { quiet: true })).reason, /quiet/);

// Sorted while the free AI was used up: its meaning goes in once that's back
env.VECTORS = { put: [], async upsert(v) { this.put.push(...v.map((x) => x.id)); }, async deleteByIds() {}, async query() { return { matches: [] }; } };
const run = env.AI.run, meaning = { embedding: Buffer.from(new Float32Array(768).fill(1).buffer).toString("base64") };
const [{ id: late }] = (await remember(env, ["Keeps bees"], "Claude")).saved;
answers = [{ things: [thing(1), thing(2)], heard: [] }, { always: [], worked_out: [] }];
await think(env);
assert.deepEqual(env.VECTORS.put, []);
env.AI.run = (m, i) => (i.dimensions ? { data: i.messages.map(() => meaning) } : run(m, i));
assert.equal((await think(env)).more, false);
assert.ok(env.VECTORS.put.includes(late));
env.AI.run = run;

// An answer with odd values in it is used as far as it goes, and a failure isn't tried again by the clock at once
await remember(env, ["Speaks Malayalam"], "Claude");
answers = [{ things: [null, { n: 1, replaces: 0 }], heard: 0 }, { always: null, worked_out: [{ text: "x", because: 1 }] }];
await think(env);
assert.equal((await get()).unseen, 0);
await post({ forget: (await get("Malayalam")).memories[0].id }); // the summary is due again
answers = [new Error("overloaded"), new Error("overloaded")];
await assert.rejects(round(env));
assert.match((await round(env, { quiet: true })).reason, /failed/);
answers = [{ always: [], worked_out: [] }];
assert.equal((await round(env)).more, true);

// This project's come a little higher, not above what was asked for. Forgetting takes what it replaced along
await remember(env, Array.from({ length: 9 }, (_, i) => ({ text: `Resume note ${i} about colours and margins`, project: "site" })), "Claude");
await remember(env, ["Resume file name is always Lal_Resume"], "Claude");
assert.ok((await recall(env, { query: "resume file name", project: "site", limit: 6 })).some((m) => /Lal_Resume/.test(m.text)));
await post({ forget: (await recall(env, { query: "pnpm" }))[0].id });
assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM memories WHERE text LIKE '%npm%'").first()).n, 0);

// The page: found, edited, forgotten and put back
let id = (await get("short answers")).memories[0].id;
await post({ edit: id, text: "Likes long answers" });
assert.equal((await get("long answers")).memories[0].text, "Likes long answers");
const gone = await post({ forget: id });
assert.equal((await recall(env, { query: "long answers" })).length, 0);
await post({ again: gone });
assert.equal((await recall(env, { query: "long answers" })).length, 1);
assert.equal((await post({ add: "- One thing\n* Another\n\n" })).saved.length, 2);
assert.match((await post({ forget: "nope" })).error, /no memory/);

// Agents: forgetting and remembering need a connection that may write
const use = (name, args, scopes) => callTool({ env, by: "Claude", conn: { scopes } }, { name, arguments: args }).then((r) => r.result);
assert.ok((await use("remember", { memories: ["Has a cat"] }, ["read"])).isError);
await use("remember", { memories: ["Has a cat called Mishti"], project: "" }, ["read", "write"]);
assert.match((await use("recall", { query: "cat" }, ["read"])).content[0].text, /Mishti/);
assert.match((await use("recall", {}, ["read"])).content[0].text, /about_them/);
await post({ forget_all: true });
assert.deepEqual([(await get()).total, await summary(env)], [0, ""]);
console.log("memory ok");
