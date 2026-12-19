// Takes pasted links or an uploaded export, drops them in the R2 inbox, and (if a GitHub
// token is set) starts the sync workflow right away instead of waiting for the hourly run.

const MAX_BYTES = 90 * 1024 * 1024;

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

async function startSync(env) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return false;
  const res = await fetch(
    `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/sync.yml/dispatches`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.GITHUB_TOKEN}`,
        accept: "application/vnd.github+json",
        "user-agent": "docsource",
        "x-github-api-version": "2022-11-28",
      },
      body: JSON.stringify({ ref: env.GITHUB_BRANCH || "main" }),
    },
  );
  return res.status === 204;
}

export async function onRequestPost({ request, env }) {
  let form;
  try { form = await request.formData(); } catch { return Response.json({ error: "Send a form" }, { status: 400 }); }

  const s = stamp();
  const added = [];
  const links = String(form.get("links") || "").trim();
  if (links) {
    await env.MEDIA.put(`inbox/${s}-links.txt`, links, { httpMetadata: { contentType: "text/plain" } });
    added.push("links.txt");
  }
  for (const file of form.getAll("file")) {
    if (typeof file === "string" || !file.size) continue;
    if (file.size > MAX_BYTES) {
      return Response.json({ error: `${file.name} is over 90 MB: export only "Saved" from Instagram` }, { status: 413 });
    }
    const name = file.name.replace(/[^\w.-]/g, "_").slice(-80);
    await env.MEDIA.put(`inbox/${s}-${name}`, file.stream(), { httpMetadata: { contentType: file.type || "application/octet-stream" } });
    added.push(name);
  }
  if (!added.length) return Response.json({ error: "Nothing to add: paste a link or choose a file" }, { status: 400 });

  let dispatched = false;
  try { dispatched = await startSync(env); } catch { dispatched = false; }
  return Response.json({ ok: true, added, dispatched });
}
