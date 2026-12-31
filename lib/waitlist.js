// People who asked to be let in, from the landing page (site/landing.html). One small file each, named after their
// address, so signing up twice changes nothing and two people at once don't get in each other's way:
//
//   auth/waitlist/<sha-256 of the address>.json   { email, at }
//
// Only this docsource has a landing page. A copy someone runs for themselves opens on its sign-in page, as before.

import { address } from "./people.js";
import { readJSON, writeJSON } from "./actions.js";
import { plain } from "./signin.js";

const FOLDER = "auth/waitlist/";
const AN_HOUR = 40; // tries from one address on the internet: many phones on one mobile network share theirs, a script goes well past it
export const hasLanding = (env) => env.GITHUB_REPO === "govindplal/docsource";

const hash = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const file = async (email) => `${FOLDER}${await hash(plain(email))}.json`;

export async function join(env, email) {
  email = address(email);
  const key = await file(email);
  if (!(await env.MEDIA.head(key))) await writeJSON(env.MEDIA, key, { email, at: Date.now() });
}

export async function waitlist(env) {
  const all = [];
  let cursor;
  do {
    const page = await env.MEDIA.list({ prefix: FOLDER, cursor });
    all.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : null;
  } while (cursor && all.length < 1000); // shortcut: the first thousand, page through them when there are more
  const people = [];
  for (let i = 0; i < all.length; i += 40) people.push(...await Promise.all(all.slice(i, i + 40).map((k) => readJSON(env.MEDIA, k, null))));
  return people.filter(Boolean).sort((a, b) => a.at - b.at);
}

export const leave = async (env, email) => env.MEDIA.delete(await file(email));

// Counted in Cloudflare's cache for an hour, and nowhere else. Per data centre, which is enough to slow a script down
export async function tooMany(request, later) {
  if (typeof caches === "undefined" || !caches.default) return false;
  const key = new Request(`https://waitlist.invalid/${await hash(request.headers.get("cf-connecting-ip") || "")}/${Math.floor(Date.now() / 36e5)}`);
  const n = Number(await (await caches.default.match(key))?.text()) || 0;
  later(caches.default.put(key, new Response(String(n + 1), { headers: { "cache-control": "max-age=3600" } })));
  return n >= AN_HOUR;
}
