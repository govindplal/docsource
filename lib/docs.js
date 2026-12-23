// Documents sent to the site: uploads, the Drive script, and notes agents save. Each leaves a record in
// docs-inbox/ that the next sync reads (pipeline/docs.py). A note's words are indexed right away too, so
// agents can find it before that.

import { DOCS, ID } from "./ids.js";
import { about, words } from "./search-index.js";

export const MAX_FILE = 25 * 1024 * 1024;
const KINDS = {
  pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", epub: "application/epub+zip",
  md: "text/markdown", txt: "text/plain", csv: "text/csv", html: "text/html",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
};
export const extOf = (name) => { const e = String(name || "").split(".").pop().toLowerCase(); return KINDS[e] ? e : ""; };
const clean = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const asJSON = { httpMetadata: { contentType: "application/json" } };
// Records of one document sort in the order they were sent
const inboxKey = (id) => `docs-inbox/${id.replace(":", "_")}.${Date.now()}.json`;

export async function sendRecord(env, record) {
  if (!ID.test(record.id) || !DOCS.includes(record.id.split(":")[0])) throw new Error("Unknown document id");
  await env.MEDIA.put(inboxKey(record.id), JSON.stringify(record), asJSON);
}

// A file from the Add window: the original is kept, next to its text
export async function saveUpload(env, file) {
  const ext = extOf(file.name);
  if (!ext) throw new Error(`${file.name}: this kind of file can't be read. Try PDF, Word, PowerPoint, Excel, EPUB, Markdown, text or a picture`);
  if (file.size > MAX_FILE) throw new Error(`${file.name} is over 25 MB`);
  // The same file again updates the one that's there
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${file.name}|${file.size}`));
  const id = [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
  const picture = KINDS[ext].startsWith("image/");
  const key = picture ? `docs-files/${id}.${ext}` : `media/up/${id}/original.${ext}`;
  await env.MEDIA.put(key, file.stream(), { httpMetadata: { contentType: KINDS[ext] } });
  await sendRecord(env, { id: `up:${id}`, title: clean(file.name.replace(/\.[^.]+$/, "").replace(/_+/g, " "), 200), name: file.name.slice(0, 200), mime: KINDS[ext],
    file: key, modified_at: Math.floor(Date.now() / 1000) });
  return `up:${id}`;
}

function split(text, size = 1200) {
  const out = [];
  let current = "";
  for (let block of text.split(/\n\s*\n/)) {
    block = block.trim();
    while (block.length > size) {
      let cut = Math.max(block.lastIndexOf("\n", size), block.lastIndexOf(" ", size));
      if (cut < size / 2) cut = size;
      if (current) { out.push(current); current = ""; }
      out.push(block.slice(0, cut).trim());
      block = block.slice(cut).trim();
    }
    if (!block) continue;
    if (current && current.length + block.length > size) { out.push(current); current = block; } else current = current ? `${current}\n\n${block}` : block;
  }
  if (current) out.push(current);
  return out;
}

export const noteKey = (id) => `media/nb/${id.slice(3)}/doc.md`;

// A note: its text is stored and searchable now, and joins the library on the site at the next sync
export async function saveNote(env, { id, title, text, tags = [], url = "", by = "", created_at }) {
  text = String(text || "").replace(/\r\n?/g, "\n").trim().slice(0, 200000);
  title = clean(title, 200) || clean(text.split("\n").find((l) => l.trim()), 80) || "Note";
  if (!text) throw new Error("The note is empty");
  id ||= `nb:${Date.now().toString(36)}${[...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  tags = [...new Set(tags.map((t) => clean(t, 40).toLowerCase()).filter(Boolean))].slice(0, 12);
  url = /^https?:\/\//.test(url) ? clean(url, 500) : "";
  const now = Math.floor(Date.now() / 1000);
  const stored = env.MEDIA.put(noteKey(id), text, { httpMetadata: { contentType: "text/markdown; charset=utf-8" } });
  const queued = sendRecord(env, { id, title, text, type: "Note", tags, url, by, created_at: created_at || now, modified_at: now });
  const index = async () => {
    if (!env.DB) return;
    const summary = clean(text.replace(/[#*>`]/g, ""), 300);
    await words(env, [{ id, platform: "nb", passages: [["notes", "", null, [title, by, ...tags].join("\n")], ...split(text).slice(0, 200).map((p) => ["doc", "", null, p])] }]);
    await about(env, [{ id, platform: "nb", about: clean(`${title}. ${summary}`, 1200), category: "", saved_at: now, visible: true,
      card: { title, url, summary, tags, created: created_at || now, doc: { type: "Note", words: text.split(/\s+/).length, text: noteKey(id), ...(by ? { by } : {}) } } }]);
  };
  await Promise.all([stored, queued, index()]);
  return { id, title };
}
