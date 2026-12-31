// Who may use this docsource, for its owner: everyone let in has a library of their own (lib/people.js).
//   GET    { owner, people: [{ who, email, added_at }], waiting: [{ email, at }], google }   waiting: from the landing
//          page (lib/waitlist.js). google: whether signing in with Google is set up
//   POST   { add: email }, { remove: who }, { unwait: email } or { owner: email }, your own Google address

import { letIn, letOut, ownerIs, peopleOf } from "../../lib/people.js";
import { hasLanding, leave, waitlist } from "../../lib/waitlist.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
const shown = async (env) => {
  const [{ owner, people }, waiting] = await Promise.all([peopleOf(env), hasLanding(env) ? waitlist(env) : null]);
  return json({ owner, waiting, google: !!env.GOOGLE_CLIENT_ID, people: Object.entries(people).filter(([, p]) => !p.out).map(([who, p]) => ({ who, email: p.email, added_at: p.added_at })) });
};

export async function onRequest({ request, data: { env } }) {
  if (env.WHO) return json({ error: "Only the owner can do this" }, 403);
  if (request.method === "GET") return shown(env);
  if (request.method !== "POST" || request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "Do this on the site" }, 403);
  try {
    const body = await request.json();
    if (body.add) {
      await letIn(env, body.add);
      await leave(env, body.add);
    } else if (body.unwait) await leave(env, body.unwait);
    else if (body.remove) await letOut(env, String(body.remove));
    else if ("owner" in body) await ownerIs(env, body.owner);
    else throw new Error("Nothing to do");
  } catch (e) { return json({ error: String(e?.message || e).slice(0, 200) }, 400); }
  return shown(env);
}
