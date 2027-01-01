// What you type to Claude Code, sent by a hook (site/app.js has the one to copy), with a token that can only do this.
// Your own words wait to be thought over like the chat's (lib/memory.js), and that you were at it says what you're
// working on (lib/doing.js). Claude's answers never come here.
//   POST { prompt, cwd }   as Claude Code's UserPromptSubmit hook sends them

import { verify } from "../../lib/agents.js";
import { forward } from "../../lib/cloud.js";
import { sign } from "../../lib/doing.js";
import { hear } from "../../lib/memory.js";
import { libraryOf } from "../../lib/people.js";

export async function onRequest({ request, data: { env: site }, waitUntil }) {
  const conn = await verify(request, site, waitUntil), env = conn && (await libraryOf(site, conn.who));
  if (!env || !conn.scopes.includes("hear")) return Response.json({ error: "This token can't do that" }, { status: 401 });
  if (env.REMOTE) return forward(request, env, conn);
  const { prompt, cwd } = await request.json().catch(() => ({}));
  if (request.method !== "POST" || typeof prompt !== "string") return Response.json({ error: "Send { prompt, cwd }" }, { status: 400 });
  const project = String(cwd || "").split(/[\\/]/).filter(Boolean).pop() || "";
  // After answering, so Claude Code never waits for it. An empty answer changes nothing there
  waitUntil(Promise.allSettled([project && sign(env, "code", project), hear(env, prompt.slice(0, 20000), { by: "Claude Code", project })]));
  return new Response(null, { status: 204 });
}
