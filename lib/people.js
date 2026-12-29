// The people who use this docsource. The owner has everything where it always was, and the site's password. Everyone
// else is let in by the owner, signs in with Google (lib/signin.js), and has a library of their own.
//
//   auth/people.json   { owner: "their Google address", people: { <who>: { email, added_at, out } } }
//
// The rest of the code only ever sees one library, in `env`. For anyone but the owner, libraryOf makes an env whose
// files live under people/<who>/, whose tables have names of their own, and whose vectors have namespaces of their own.
// WHO says whose it is, and ROOT is the real env, for the few things that belong to the whole site (connections of
// agents, Modal's address).
//
// Someone who connected their own Cloudflare account has their library there instead: then there's only REMOTE, where to
// pass what they ask on to (lib/cloud.js).

import { readJSON, writeJSON } from "./actions.js";
import { cloudOf } from "./cloud.js";
import { plain } from "./signin.js";

export const FILE = "auth/people.json";
const WHO = /^[a-f0-9]{8}$/;
export const TABLES = ["posts", "passages", "near", "memories", "memory_words", "about_you", "posts_saved"];
const NAMES = new RegExp(`\\b(${TABLES.join("|")})\\b`, "g"); // columns with these names change too, so read them AS something else

function files(bucket, at) {
  const out = (o) => ({ key: o.key.slice(at.length), size: o.size, uploaded: o.uploaded, etag: o.etag, httpEtag: o.httpEtag, httpMetadata: o.httpMetadata });
  return {
    get: (key, how) => bucket.get(at + key, how),
    head: (key) => bucket.head(at + key),
    put: (key, value, how) => bucket.put(at + key, value, how),
    delete: (keys) => bucket.delete(Array.isArray(keys) ? keys.map((k) => at + k) : at + keys),
    async list({ prefix = "", ...how } = {}) {
      const page = await bucket.list({ ...how, prefix: at + prefix });
      return { objects: page.objects.map(out), truncated: page.truncated, cursor: page.cursor,
        delimitedPrefixes: (page.delimitedPrefixes || []).map((p) => p.slice(at.length)) };
    },
  };
}
const tables = (db, who) => ({ prepare: (sql) => db.prepare(sql.replace(NAMES, `p${who}_$1`)), batch: (list) => db.batch(list) });
function vectors(index, who) {
  const mine = (id) => `${who}:${id}`, space = (how) => ({ ...how, namespace: `${who}-${how.namespace}` });
  const back = (found) => ({ ...found, matches: (found?.matches || []).map((m) => ({ ...m, id: m.id.slice(who.length + 1) })) });
  return {
    query: async (vector, how) => back(await index.query(vector, space(how))),
    queryById: async (id, how) => back(await index.queryById(mine(id), space(how))),
    // An id can be 64 long at most. One that isn't is still found by its words
    upsert: async (list) => { const fit = list.map((v) => ({ ...space(v), id: mine(v.id) })).filter((v) => v.id.length <= 64); return fit.length ? index.upsert(fit) : null; },
    deleteByIds: (ids) => index.deleteByIds(ids.map(mine)),
    describe: () => index.describe(),
  };
}

const made = new WeakMap(); // env → who → their env
function viewOf(env, who) {
  if (!WHO.test(who)) throw new Error("Unknown person");
  if (!made.has(env)) made.set(env, new Map());
  const all = made.get(env);
  if (!all.has(who)) all.set(who, { WHO: who, ROOT: env, MEDIA: files(env.MEDIA, `people/${who}/`), DB: env.DB && tables(env.DB, who), VECTORS: env.VECTORS && vectors(env.VECTORS, who) });
  return { ...env, ...all.get(who) };
}

export const peopleOf = (env) => readJSON(env.MEDIA, FILE, {}).then((all) => ({ owner: "", ...all, people: all.people || {} }));

// Someone's library, or null when they aren't let in (any more). No `who` is the owner
export async function libraryOf(env, who) {
  if (!who || env.KEY) return env; // in someone's own Worker (the gate) everything is theirs
  const [{ people }, cloud] = await Promise.all([peopleOf(env), cloudOf(env, who)]), person = people[who];
  if (!person || person.out) return null;
  if (!cloud?.live) return { ...viewOf(env, who), EMAIL: person.email, MOVING: !!cloud?.moving };
  return { ...env, WHO: who, EMAIL: person.email, ROOT: env, REMOTE: { url: cloud.url, key: cloud.key }, MEDIA: undefined, DB: undefined, VECTORS: undefined, AI: undefined };
}

// Whose Google account this is: "" for the owner, someone's who, or null for nobody's
export async function whoIs(env, email) {
  const { owner, people } = await peopleOf(env);
  if (owner && plain(owner) === plain(email)) return "";
  return Object.keys(people).find((who) => !people[who].out && plain(people[who].email) === plain(email)) ?? null;
}

const address = (s) => {
  const email = String(s || "").trim().toLowerCase();
  if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email) || email.length > 200) throw new Error("That isn't an email address");
  return email;
};

// Someone who was let in before gets the same library back
export async function letIn(env, email) {
  email = address(email);
  const all = await peopleOf(env);
  if (all.owner && plain(all.owner) === plain(email)) throw new Error("That's your own address");
  let who = Object.keys(all.people).find((w) => plain(all.people[w].email) === plain(email));
  if (!who) {
    who = [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("");
    // Their tables are made like the owner's (the memory makes its own, lib/memory.js)
    const { results } = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE name IN ('posts', 'passages', 'near', 'posts_saved') ORDER BY type = 'index'").all();
    const db = viewOf(env, who).DB;
    await env.DB.batch(results.map((r) => db.prepare(r.sql.replace(/^CREATE (VIRTUAL TABLE|TABLE|INDEX) (IF NOT EXISTS )?/i, "CREATE $1 IF NOT EXISTS "))));
  }
  all.people[who] = { added_at: Date.now(), ...all.people[who], email, out: undefined };
  await writeJSON(env.MEDIA, FILE, all);
  return who;
}

// They can't get in any more, and nor can their agents. Nothing of theirs is deleted
export async function letOut(env, who) {
  const all = await peopleOf(env);
  if (!all.people[who]) throw new Error("There's nobody like that");
  all.people[who].out = true;
  await writeJSON(env.MEDIA, FILE, all);
}

export async function ownerIs(env, email) {
  email = email ? address(email) : "";
  const all = await peopleOf(env);
  if (email && Object.values(all.people).some((p) => !p.out && plain(p.email) === plain(email))) throw new Error("That address belongs to someone you let in");
  await writeJSON(env.MEDIA, FILE, { ...all, owner: email });
}
