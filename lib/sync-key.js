// The sync has no password. It proves itself with a one-run key it writes to R2
// (auth/sort-ai/<key>.json), which needs the R2 credentials only it has, and deletes when it ends.
// The rules job on Modal (cloud/brain.py) does the same under auth/modal-rules/, so a sync tidying
// its own old keys doesn't remove one that's in use.

const KEY_LIFETIME_MS = 8 * 3600 * 1000;

// Returns a refusal to send back, or null when the request comes from the sync
export async function refuseUnlessSync(request, env) {
  if (env.CHECKED) return null; // in someone's own Worker, passed on by the site, which checked (lib/cloud.js)
  const key = request.headers.get("x-docsource-key") || "";
  if (!/^[a-f0-9]{64}$/.test(key)) return Response.json({ error: "forbidden" }, { status: 403 });
  const proof = (await env.MEDIA.head(`auth/sort-ai/${key}.json`)) || (await env.MEDIA.head(`auth/modal-rules/${key}.json`));
  if (!proof || Date.now() - proof.uploaded.getTime() > KEY_LIFETIME_MS) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }
  return null;
}

// Workers AI errors that mean the free daily allowance is used up
export function usedUp(message) {
  return /neuron|allocation|4006/i.test(String(message || ""));
}
