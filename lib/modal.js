// Calls one of the apps on Modal (cloud/). Its address is in R2 (`config`, written when it's deployed), and
// the site proves itself with a one-time key it writes to R2, which only the two of them can reach.

import { readJSON } from "./actions.js";

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

// Returns the response, or null when that app isn't set up
export async function callModal(env, config, path, body, signal) {
  env = env.ROOT || env; // one Modal for everyone (lib/people.js)
  const at = await readJSON(env.MEDIA, config, null);
  if (!at?.url) return null;
  const key = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.MEDIA.put(`auth/modal-call/${key}.json`, "{}");
  const r = await fetch(`${at.url}${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, ...body }), signal,
  });
  if (!r.ok) throw new Error(`Modal answered ${r.status}`);
  return r;
}
