// The chat with Claude, on your own Claude plan. Claude Code answers on your Modal account (cloud/chat.py);
// this passes your message on and streams back what it says, one JSON object a line.
//   GET            your chats, newest first; ?id= one of them
//   POST           { message, id, about? }: say something. about: { id, title } of the save you have open
//   POST           { check: true }: does the token work?
//   DELETE ?id=    delete a chat for good

import { readJSON } from "../../lib/actions.js";
import { ID } from "../../lib/ids.js";
import { callModal } from "../../lib/modal.js";

const CHAT = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SHOWN = 30;
const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestGet({ request, env }) {
  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    const chat = CHAT.test(id) && (await readJSON(env.MEDIA, `data/chats/${id}.json`, null));
    return chat ? json(chat) : json({ error: "That chat isn't here any more" }, 404);
  }
  const found = [];
  for (let cursor; ;) {
    const page = await env.MEDIA.list({ prefix: "data/chats/", cursor });
    found.push(...page.objects.filter((o) => o.key.endsWith(".json")));
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  const newest = found.sort((a, b) => b.uploaded - a.uploaded).slice(0, SHOWN);
  const chats = (await Promise.all(newest.map((o) => readJSON(env.MEDIA, o.key, null)))).filter(Boolean);
  return json({ chats: chats.map(({ id: chat, title, updated_at }) => ({ id: chat, title, updated_at })) });
}

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Send JSON" }, 400); }
  try {
    if (body?.check) {
      const r = await callModal(env, "config/chat.json", "/check", {});
      return r ? json(await r.json()) : json({ error: "The chat isn't on Modal yet" }, 409);
    }
    const message = String(body?.message || "").trim();
    if (!message) return json({ error: "Say something first" }, 400);
    if (message.length > 8000) return json({ error: "That's too long: keep it under 8,000 characters" }, 400);
    if (!CHAT.test(body.id)) return json({ error: "Unknown chat" }, 400);
    const about = ID.test(body.about?.id) ? { id: body.about.id, title: String(body.about.title || "").replace(/\s+/g, " ").slice(0, 200) } : null;
    const r = await callModal(env, "config/chat.json", "/chat", { id: body.id, message, about }, request.signal);
    if (!r) return json({ error: "The chat isn't on Modal yet" }, 409);
    return new Response(r.body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform" } });
  } catch (e) {
    return json({ error: `Couldn't reach Claude (${String(e?.message || e).slice(0, 120)})` }, 502);
  }
}

export async function onRequestDelete({ request, env }) {
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!CHAT.test(id)) return json({ error: "Unknown chat" }, 400);
  await env.MEDIA.delete([`data/chats/${id}.json`, `data/chats/${id}.jsonl`]);
  return json({ ok: true });
}
