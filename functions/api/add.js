// Takes links (posts or web pages), an uploaded export or documents, drops them in the R2 inbox, and (if a GitHub
// token is set) starts the sync workflow right away instead of waiting for the hourly run.

import { startSync } from "../../lib/github.js";
import { saveNote, saveUpload } from "../../lib/docs.js";
import { saveLinks, stamp } from "../../lib/pages.js";

const MAX_BYTES = 90 * 1024 * 1024;

export async function onRequestPost({ request, data: { env } }) {
  let form;
  try { form = await request.formData(); } catch { return Response.json({ error: "Send a form" }, { status: 400 }); }

  const s = stamp();
  const added = [];
  const { posts, pages } = await saveLinks(env, form.get("links"), { html: form.get("html"), title: form.get("title"), origin: new URL(request.url).origin });
  added.push(...posts, ...pages.map((p) => p.url));
  for (const file of form.getAll("file")) {
    if (typeof file === "string" || !file.size) continue;
    if (file.size > MAX_BYTES) {
      return Response.json({ error: `${file.name} is over 90 MB: export only "Saved" from Instagram` }, { status: 413 });
    }
    const name = file.name.replace(/[^\w.-]/g, "_").slice(-80);
    await env.MEDIA.put(`inbox/${s}-${name}`, file.stream(), { httpMetadata: { contentType: file.type || "application/octet-stream" } });
    added.push(name);
  }
  // Documents and pictures of your own: kept as they are, and read by the next sync
  for (const file of form.getAll("doc")) {
    if (typeof file === "string" || !file.size) continue;
    try { await saveUpload(env, file); } catch (e) { return Response.json({ error: String(e.message || e) }, { status: 400 }); }
    added.push(file.name);
  }
  // Words without a link are a note of your own
  const words = String(form.get("links") || "").trim();
  const note = words && !posts.length && !pages.length ? await saveNote(env, { text: words }) : null;
  if (note) added.push(note.title);
  if (!added.length) return Response.json({ error: "Nothing to add: paste a link or choose a file" }, { status: 400 });

  let dispatched = false;
  // More files are on their way (site/app.js sends them one by one): the last one starts it
  if (!form.has("more")) try { dispatched = await startSync(env); } catch { dispatched = false; }
  return Response.json({ ok: true, added, dispatched, ...(note ? { note: note.id } : {}) });
}
