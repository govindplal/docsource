// Workers AI for the sync, on the site's own AI binding and Cloudflare's free daily allowance.
// The sync sends a model input; this runs it. Only the sync can call it: it proves itself with a
// key it wrote to R2 (auth/sort-ai/<key>.json), which needs the R2 credentials only it has.

const MODELS = {
  speech: "@cf/openai/whisper-large-v3-turbo",
  vision: "@cf/google/gemma-4-26b-a4b-it",
};
const KEY_LIFETIME_MS = 8 * 3600 * 1000;

export async function onRequestPost({ request, env }) {
  const key = request.headers.get("x-docsource-key") || "";
  if (!/^[a-f0-9]{64}$/.test(key)) return Response.json({ error: "forbidden" }, { status: 403 });
  const proof = await env.MEDIA.head(`auth/sort-ai/${key}.json`);
  if (!proof || Date.now() - proof.uploaded.getTime() > KEY_LIFETIME_MS) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }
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
    const used_up = /neuron|allocation|4006/i.test(message);
    return Response.json(
      { success: false, errors: [{ message, ...(used_up ? { code: 4006 } : {}) }] },
      { status: used_up || /429|rate limit/i.test(message) ? 429 : 502 },
    );
  }
}
