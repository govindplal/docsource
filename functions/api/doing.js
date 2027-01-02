// What you're working on, the saves that fit it, and what you said you'd do (lib/doing.js). And the phone's Monday
// note (lib/push.js).
//   GET                         { doing, said, opened, key }        ?note=1  what the notification says
//   POST { no: id }             you aren't working on that                { yes: id }  you are after all
//   POST { open: id }           you opened a save                         { saw: [ids] }  the picks you were shown today
//   POST { said: id, state }    open, done or dropped
//   POST { ring: subscription, zone }   notify this device on Mondays     { quiet: endpoint }  stop

import { change, working } from "../../lib/doing.js";
import { keyFor, note, quiet, subscribe } from "../../lib/push.js";

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestGet({ request, data: { env } }) {
  if (new URL(request.url).searchParams.has("note")) return json(await note(env));
  if (!env.DB) return json({ doing: [], said: [], opened: [] });
  const [all, key] = await Promise.all([working(env), keyFor(env)]);
  return json({ ...all, key });
}

export async function onRequestPost({ request, data: { env } }) {
  const b = await request.json().catch(() => ({}));
  try {
    if (b.ring) await subscribe(env, b.ring, String(b.zone || ""));
    else if (b.quiet) await quiet(env, String(b.quiet));
    else await change(env, b);
    return json({ ok: true });
  } catch (e) { return json({ error: String(e?.message || e).slice(0, 200) }, 400); }
}
