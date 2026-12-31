// The people who use this docsource. The owner has everything where it always was, and the site's password. Everyone
// else is let in by the owner, signs in with Google (lib/signin.js), and has a library of their own.
//
//   auth/people.json   { owner: "their Google address", people: { <who>: { email, added_at, out } } }
//
// Nobody's library is kept with the owner's: everyone connects a Cloudflare account of their own before anything opens, and
// theirs is there. Here they only have REMOTE, where to pass what they ask on to (lib/cloud.js), and nothing of the
// owner's: no files, tables, vectors or AI. WHO says who they are, and ROOT is the site's own env, for the few things
// that are kept here for everyone (this file, their accounts, the connections of agents).

import { readJSON, writeJSON } from "./actions.js";
import { cloudOf } from "./cloud.js";
import { plain } from "./signin.js";

export const FILE = "auth/people.json";
export const peopleOf = (env) => readJSON(env.MEDIA, FILE, {}).then((all) => ({ owner: "", ...all, people: all.people || {} }));

// Someone the owner let in, or null when they aren't (any more). REMOTE is null until their account is set up
export async function personOf(env, who) {
  const [{ people }, cloud] = await Promise.all([peopleOf(env), cloudOf(env, who)]), person = people[who];
  if (!person || person.out) return null;
  return { ...env, WHO: who, EMAIL: person.email, ROOT: env, REMOTE: cloud?.live ? { url: cloud.url, key: cloud.key } : null, MEDIA: undefined, DB: undefined, VECTORS: undefined, AI: undefined };
}

// The library behind a session, a token or a key, or null when there's none. No `who` is the owner
export async function libraryOf(env, who) {
  if (!who || env.KEY) return env; // in someone's own Worker (the gate) everything is theirs
  const person = await personOf(env, who);
  return person?.REMOTE ? person : null;
}

// Whose Google account this is: "" for the owner, someone's who, or null for nobody's
export async function whoIs(env, email) {
  const { owner, people } = await peopleOf(env);
  if (owner && plain(owner) === plain(email)) return "";
  return Object.keys(people).find((who) => !people[who].out && plain(people[who].email) === plain(email)) ?? null;
}

export const address = (s) => {
  const email = String(s || "").trim().toLowerCase();
  if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email) || email.length > 200) throw new Error("That isn't an email address");
  return email;
};

// Someone who was let in before gets the same library back
export async function letIn(env, email) {
  email = address(email);
  const all = await peopleOf(env);
  if (all.owner && plain(all.owner) === plain(email)) throw new Error("That's your own address");
  const who = Object.keys(all.people).find((w) => plain(all.people[w].email) === plain(email))
    || [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("");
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
