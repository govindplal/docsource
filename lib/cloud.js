// Someone's own Cloudflare account, and their own Modal. Until they connect one they share the owner's (lib/people.js).
//
// Their account gets a Worker with this same code (functions/, compiled), and storage, a database, a search index and
// AI of its own, so everything they do is on their own free plan. They still use this site: the gate passes what they
// ask on to their Worker (forward), which only answers those who know its key. Setting it up, and updating it, is
// pipeline/own.py, on GitHub.
//
//   auth/cloud/<who>.json   { account, token, id, state, why, at, live, moving, url, key, modal: { id, secret, state, why, at, live } }
//     state   "setting up", "ready" or "problem" (why)          live   what they ask goes to their Worker
//     moving  their library is being copied there: nothing can change until it's done

import { readJSON, writeJSON } from "./actions.js";
import { dispatch } from "./github.js";

const fileOf = (who) => `auth/cloud/${who}.json`;
export const cloudOf = (site, who) => readJSON(site.MEDIA, fileOf(who), null);

// Passes a request on to someone's Worker. conn: the agent's connection, when it's an agent that asks
export function forward(request, { REMOTE, WHO, EMAIL }, conn) {
  const { pathname, search } = new URL(request.url);
  const out = new Request(new URL(pathname + search, REMOTE.url), request);
  for (const h of ["cookie", "authorization", "host"]) out.headers.delete(h); // they're for this site only
  out.headers.set("x-docsource-site", encodeURIComponent(JSON.stringify({ key: REMOTE.key, who: WHO, email: EMAIL, conn })));
  return fetch(out, { redirect: "manual" });
}

// ---------- connecting ----------
const NEEDS = [["r2/buckets", "Workers R2 Storage"], ["d1/database", "D1"], ["vectorize/v2/indexes", "Vectorize"], ["workers/scripts", "Workers Scripts"]];
async function ask(token, path) {
  const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, { headers: { authorization: `Bearer ${token}` } });
  return r.json().catch(() => ({ success: false, errors: [] }));
}

// What the token opens: { account, id }. Throws what they have to do when it isn't enough
async function check(token, account) {
  if (!/^[\w-]{30,200}$/.test(token)) throw new Error("That doesn't look like a Cloudflare token. Copy the whole of it");
  if (account && !/^[a-f0-9]{32}$/.test(account)) throw new Error("An account ID is 32 letters and numbers");
  const accounts = account ? [{ id: account }] : (await ask(token, "/accounts")).result || [];
  if (accounts.length !== 1) throw Object.assign(new Error(accounts.length ? "This token opens several accounts. Say which one" : "Cloudflare didn't say which account this is. Check the token, or put in your account ID"), { need: "account" });
  const at = `/accounts/${accounts[0].id}`;
  const [own, user, ...found] = await Promise.all([ask(token, `${at}/tokens/verify`), ask(token, "/user/tokens/verify"), ...NEEDS.map(([path]) => ask(token, `${at}/${path}`))]);
  const id = own.result?.id || user.result?.id;
  if (!id) throw new Error("Cloudflare doesn't know that token. Copy it again, or make a new one");
  if (found[0].errors?.some((e) => e.code === 10042)) throw new Error("Storage isn't switched on yet: do step 2, then press Connect again");
  const missing = NEEDS.filter((_, i) => !found[i].success).map(([, name]) => name);
  if (missing.length) throw new Error(`This token can't use ${missing.join(" or ")}. Edit it at Cloudflare, add ${missing.join(" and ")} with Edit, then press Connect again`);
  return { account: accounts[0].id, id };
}

const start = async (env, who) => { if (!(await dispatch(env, "connect.yml", { who }).catch(() => false))) throw new Error("Couldn't start setting it up. Try again in a minute"); };
const save = (env, who, all) => writeJSON(env.ROOT.MEDIA, fileOf(who), all);

export async function connectCloudflare(env, token, account) {
  const got = await check(token, account), before = await cloudOf(env.ROOT, env.WHO);
  if (before?.live && before.account !== got.account) throw new Error("Your library is in another Cloudflare account. Use a token from that one");
  await save(env, env.WHO, { ...before, ...got, token, state: "setting up", why: "", at: Date.now() });
  await start(env, env.WHO);
}

// said: whatever Modal shows when it makes a token, as long as both parts are in it
export async function connectModal(env, said) {
  const id = String(said).match(/\bak-[A-Za-z0-9]{10,}/)?.[0], secret = String(said).match(/\bas-[A-Za-z0-9]{10,}/)?.[0];
  if (!id || !secret) throw new Error("Paste both parts: the one that starts with ak- and the one that starts with as-");
  const before = await cloudOf(env.ROOT, env.WHO);
  if (!before?.live) throw new Error("Connect Cloudflare first");
  await save(env, env.WHO, { ...before, modal: { ...before.modal, id, secret, state: "setting up", why: "", at: Date.now() } });
  await start(env, env.WHO);
}

// What the page may know: never the tokens
export async function planOf(env) {
  const all = await cloudOf(env.ROOT, env.WHO);
  const brief = (p) => {
    if (!p) return { state: "none" };
    const stuck = p.state === "setting up" && Date.now() - p.at > 20 * 60e3;
    return { state: stuck ? "problem" : p.state, why: stuck ? "It took too long. Try again" : p.why || "", live: !!p.live };
  };
  return { cloudflare: { ...brief(all), moving: !!all?.moving }, modal: brief(all?.modal) };
}
