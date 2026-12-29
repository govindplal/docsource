// Workers AI for the sync, on the site's own AI binding and Cloudflare's free daily allowance.
// The sync sends a model input; this runs it. Only the sync can call it: it proves itself with a
// key it wrote to R2 (auth/sort-ai/<key>.json), which needs the R2 credentials only it has.

import { refuseUnlessSync, usedUp } from "../../lib/sync-key.js";

const MODELS = {
  speech: "@cf/openai/whisper-large-v3-turbo",
  vision: "@cf/google/gemma-4-26b-a4b-it",
};

export async function onRequestPost({ request, data: { env } }) {
  const refused = await refuseUnlessSync(request, env);
  if (refused) return refused;
  if (!env.AI) return Response.json({ success: false, errors: [{ message: "The site has no AI binding" }] }, { status: 500 });

  let body;
  try { body = await request.json(); } catch { return Response.json({ error: "Send JSON" }, { status: 400 }); }
  const model = MODELS[body?.model];
  if (!model || !body.input || typeof body.input !== "object") {
    return Response.json({ error: "Needs model (speech or vision) and input" }, { status: 400 });
  }
  try {
    const result = await env.AI.run(model, body.input);
    return Response.json({ success: true, result });
  } catch (e) {
    const message = String(e?.message || e).slice(0, 500);
    const used_up = usedUp(message);
    return Response.json(
      { success: false, errors: [{ message, ...(used_up ? { code: 4006 } : {}) }] },
      { status: used_up || /429|rate limit/i.test(message) ? 429 : 502 },
    );
  }
}
