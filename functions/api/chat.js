// The chat. If Claude is connected it answers, on your own Claude plan: Claude Code on your Modal account
// (cloud/chat.py), which this passes your message on to. If it isn't, or it can't (its limit is reached, the token has
// expired, it can't be reached), docsource's own AI does, for free (lib/ask.js). Either way what's said streams
// back one JSON object a line, and a chat can have answers from both.
//   GET            your chats, newest first; ?id= one of them
//   POST           { message, id, with?, about?, zone? }: say something. with: "docsource" to leave Claude out of it.
//                  about: { id, title } of the save you have open. zone: your time zone, for what "today" is
//   POST           { check: true }: does the Claude token work?
//   DELETE ?id=    delete a chat for good

import { readJSON, writeJSON } from "../../lib/actions.js";
import { ask, linesOf } from "../../lib/ask.js";
import { sign } from "../../lib/doing.js";
import { hear, summary } from "../../lib/memory.js";
import { ID } from "../../lib/ids.js";
import { callModal } from "../../lib/modal.js";

const CHAT = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SHOWN = 30;
const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestGet({ request, data: { env } }) {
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

const WAIT = 45e3; // for Claude's machine to start
const CONFIG = "config/chat.json"; // Claude's address on Modal, whether the token works, and until when its limit is reached

// Read again first: the token may have been checked, or the chat deployed, while Claude was answering
const remember = async (env, what) => writeJSON(env.MEDIA, CONFIG, { ...(await readJSON(env.MEDIA, CONFIG, {})), ...what });

// Claude first, then the free AI. Starting over is safe: Claude's side says `over` when it kept and changed nothing
async function* answer(env, { left, claudeToo, ...what }) {
  const free = !!(env.AI && env.DB), config = claudeToo ? await readJSON(env.MEDIA, CONFIG, null) : null;
  let instead = null;
  if (config?.ready && config.until > Date.now() && free) yield { t: "who", v: "docsource", until: config.until }; // known already
  else if (config?.ready) {
    let said = false, ended = false;
    const slow = new AbortController(), timer = setTimeout(() => slow.abort(), WAIT);
    try {
      const { id, message, about } = what;
      const r = await callModal(env, CONFIG, "/chat", { id, message, about, known: await summary(env) }, AbortSignal.any([left, slow.signal]));
      clearTimeout(timer);
      if (!r) throw new Error("no address");
      for await (const line of linesOf(r.body)) {
        const e = JSON.parse(line);
        if (e.t === "error") {
          if (e.kind === "limit") await remember(env, { until: e.until || Date.now() + 15 * 60e3 });
          if (e.kind === "token") await remember(env, { ready: false, problem: e.v });
          if (e.over && free) { instead = { kind: e.kind, until: e.until }; break; }
        }
        said ||= e.t === "text";
        ended ||= e.t === "done";
        yield e;
      }
      if (!instead && !ended && !said) throw new Error("no answer");
    } catch (e) {
      if (left.aborted) return;
      if (said || !free) { yield { t: "error", kind: "busy", v: said ? "The answer was cut off" : `Couldn't reach Claude (${String(e?.message || e).slice(0, 120)})` }; return; }
      instead = { kind: "busy" };
    } finally { clearTimeout(timer); }
    if (!instead) return;
    yield { t: "who", v: "docsource", instead, until: instead.until };
  }
  if (!free) { yield { t: "error", kind: config ? "token" : "other", v: config?.problem || "The chat isn't set up on this site yet" }; return; }
  yield* ask(env, { ...what, instead, stopped: () => left.aborted });
}

// As a stream, a JSON object a line. Closing the page or pressing Stop ends it
function stream(env, what, signal) {
  const encoder = new TextEncoder(), gone = new AbortController();
  const left = signal ? AbortSignal.any([signal, gone.signal]) : gone.signal;
  return new ReadableStream({
    async start(out) {
      try {
        for await (const e of answer(env, { ...what, left })) if (!left.aborted) out.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
        if (!left.aborted) out.close();
      } catch (e) { if (!left.aborted) out.error(e); }
    },
    cancel() { gone.abort(); },
  });
}

export async function onRequestPost({ request, data: { env }, waitUntil }) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Send JSON" }, 400); }
  try {
    if (body?.check) {
      if (env.WHO) return json({ error: "Claude in the chat is on the owner's own plan" }, 403);
      const r = await callModal(env, CONFIG, "/check", {});
      return r ? json(await r.json()) : json({ error: "The chat isn't on Modal yet" }, 409);
    }
    const message = String(body?.message || "").trim();
    if (!message) return json({ error: "Say something first" }, 400);
    if (message.length > 8000) return json({ error: "That's too long: keep it under 8,000 characters" }, 400);
    if (!CHAT.test(body.id)) return json({ error: "Unknown chat" }, 400);
    const about = ID.test(body.about?.id) ? { id: body.about.id, title: String(body.about.title || "").replace(/\s+/g, " ").slice(0, 200) } : null;
    if (env.DB) waitUntil?.(Promise.allSettled([hear(env, message), sign(env, "ask", message)]));
    const what = { origin: new URL(request.url).origin, id: body.id, message, about, zone: String(body.zone || "").slice(0, 60),
      claudeToo: body.with !== "docsource", later: (p) => waitUntil?.(p) };
    return new Response(stream(env, what, request.signal), { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform" } });
  } catch (e) {
    return json({ error: `Couldn't reach Claude (${String(e?.message || e).slice(0, 120)})` }, 502);
  }
}

export async function onRequestDelete({ request, data: { env } }) {
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!CHAT.test(id)) return json({ error: "Unknown chat" }, 400);
  await env.MEDIA.delete([`data/chats/${id}.json`, `data/chats/${id}.jsonl`]);
  return json({ ok: true });
}
