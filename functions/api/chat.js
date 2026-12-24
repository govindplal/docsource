// The chat. docsource's own AI answers for free (lib/ask.js), or Claude does on your own Claude plan: Claude Code
// on your Modal account (cloud/chat.py), which this passes your message on to. Either way what's said streams
// back one JSON object a line, and a chat can have answers from both.
//   GET            your chats, newest first; ?id= one of them
//   POST           { message, id, with?, about?, zone? }: say something. with: "claude" for Claude. about: { id, title } of
//                  the save you have open. zone: your time zone, for what "today" is
//   POST           { check: true }: does the Claude token work?
//   DELETE ?id=    delete a chat for good

import { readJSON } from "../../lib/actions.js";
import { ask } from "../../lib/ask.js";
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

const lines = (body) => new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform" } });

// An answer from the free AI, a line at a time. Closing the page or pressing Stop ends it
function answer(env, what) {
  const encoder = new TextEncoder();
  let gone = false;
  return new ReadableStream({
    async start(out) {
      try {
        for await (const e of ask(env, { ...what, stopped: () => gone })) if (!gone) out.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
        if (!gone) out.close();
      } catch (e) { if (!gone) out.error(e); }
    },
    cancel() { gone = true; },
  });
}

export async function onRequestPost({ request, env, waitUntil }) {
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
    if (body.with !== "claude") {
      if (!env.AI || !env.DB) return json({ error: "The free AI isn't set up on this site" }, 409);
      return lines(answer(env, { origin: new URL(request.url).origin, id: body.id, message, about, zone: String(body.zone || "").slice(0, 60), later: (p) => waitUntil?.(p) }));
    }
    const r = await callModal(env, "config/chat.json", "/chat", { id: body.id, message, about }, request.signal);
    if (!r) return json({ error: "The chat isn't on Modal yet" }, 409);
    return lines(r.body);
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
