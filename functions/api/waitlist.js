// Asking to be let in, from the landing page. Open to anyone (functions/_middleware.js), so it only ever adds an
// address, and says the same whether it was there already. { email, site }: `site` is a box people don't see
// and scripts fill in. Without JavaScript the form comes here itself, and gets a page

import { page } from "../../lib/page.js";
import { hasLanding, join, tooMany } from "../../lib/waitlist.js";

const DONE = "You're on the list. You'll get an email when there's room";

export async function onRequestPost({ request, data: { env }, waitUntil }) {
  if (!hasLanding(env) || request.headers.get("origin") !== new URL(request.url).origin) return Response.json({ error: "Not here" }, { status: 404 });
  const plainForm = !(request.headers.get("content-type") || "").includes("json");
  const say = (text, status = 200) => (plainForm ? page(`<h1>docsource</h1><p>${text}</p><p><a class="btn" href="/">Back</a></p>`, status)
    : Response.json(status === 200 ? { ok: true, said: text } : { error: text }, { status, headers: { "cache-control": "no-store" } }));
  let body;
  try { body = plainForm ? Object.fromEntries(await request.formData()) : await request.json(); } catch { return say("That didn't arrive in one piece. Try again", 400); }
  if (body?.site) return say(DONE);
  if (await tooMany(request, waitUntil)) return say("That's a lot of sign-ups from one place. Try again in an hour", 429);
  try { await join(env, body?.email); } catch (e) { return say(/address/.test(e?.message) ? "That doesn't look like an email address. Check it and try again" : "That didn't save. Try again in a minute", /address/.test(e?.message) ? 400 : 500); }
  return say(DONE);
}
