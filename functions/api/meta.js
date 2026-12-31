// Your choices (show as, keep or hide, groups, tags, the bin, lists, rules), what was done lately, and
// the sync status line.

import { waiting } from "../../lib/memory.js";
import { readJSON } from "../../lib/actions.js";

export async function onRequestGet({ data: { env } }) {
  const [overrides, keep, groups, deleted, notSaved, state, queue, inbox, aiJob, search, searchJob,
    tags, bin, lists, rules, activity, rulesState, settings, docsInbox, docsFailed, connections, chat, memory, modal] = await Promise.all([
    readJSON(env.MEDIA, "data/overrides.json", {}),
    readJSON(env.MEDIA, "data/keep.json", {}),
    readJSON(env.MEDIA, "data/groups.json", {}),
    readJSON(env.MEDIA, "data/deleted.json", {}),
    readJSON(env.MEDIA, "data/not_saved.json", {}),
    readJSON(env.MEDIA, "data/state.json", {}),
    readJSON(env.MEDIA, "data/queue.json", []),
    env.MEDIA.list({ prefix: "inbox/", limit: 100 }),
    readJSON(env.MEDIA, "data/ai_job.json", null),
    readJSON(env.MEDIA, "search/status.json", null),
    readJSON(env.MEDIA, "data/search_job.json", null),
    readJSON(env.MEDIA, "data/tags.json", {}),
    readJSON(env.MEDIA, "data/bin.json", { ids: {} }),
    readJSON(env.MEDIA, "data/lists.json", { lists: {} }),
    readJSON(env.MEDIA, "data/rules.json", { rules: [] }),
    readJSON(env.MEDIA, "data/activity.json", { events: [] }),
    readJSON(env.MEDIA, "data/rules_state.json", {}),
    readJSON(env.MEDIA, "data/settings.json", {}),
    env.MEDIA.list({ prefix: "docs-inbox/", limit: 1000 }),
    readJSON(env.MEDIA, "data/docs_failed.json", {}),
    readJSON(env.MEDIA, "data/connections.json", { pairs: {} }),
    readJSON(env.MEDIA, "config/chat.json", null),
    waiting(env),
    env.MEDIA.head("config/modal.json"),
  ]);
  // How far each rule has got, without the long lists of posts it has asked about
  const ruleState = Object.fromEntries(Object.entries(rulesState).map(([id, { seen, retry, ...st }]) => [id, st]));
  const waitingFiles = inbox.objects.filter((o) => !o.key.startsWith("inbox/done/")).length;
  return Response.json(
    {
      overrides,
      keep, // posts you chose to keep (true) or hide (false), whatever the AI said
      groups, // posts you put in a group of your own: id → group name
      deleted: deleted.ids || [], // posts you deleted, gone for good at the next sync
      media_gone: deleted.media || [], // posts kept as text whose pictures and videos you deleted from the bin
      not_saved: notSaved.ids || [], // Instagram posts that aren't in your Instagram saves
      tags, // your tags: id → { add, hide }
      bin: bin.ids || {}, // posts in the bin: id → { at, by }
      lists: lists.lists || {}, // your lists: id → { name, entries }
      rules: rules.rules || [], // what the AI learned from your instructions
      connections: connections.pairs || {}, // "idA|idB" → { kept, no, n }: what you said goes together
      activity: (activity.events || []).slice(-200), // what you and the rules did, newest last
      rule_state: ruleState, // per rule: whether older posts are done yet, how many were checked and done
      // Who can answer in the chat (functions/api/chat.js): docsource's own AI, and Claude (null: not on Modal yet;
      // until: when its limit ends)
      chat: { free: !!(env.AI && env.DB), claude: chat && { ready: !!chat.ready, problem: chat.problem || "", until: chat.until || 0 } },
      me: { owner: !env.WHO, email: env.EMAIL || "" }, // whose library this is
      modal: !!modal, // rules need the GPU there (cloud/brain.py): until it's connected they wait
      memory, // how many lines about you wait for you to look at them (lib/memory.js)
      settings, // away_minutes: how long you're away before rules do older posts
      status: {
        last_run: state.last_run || null, running: state.running || null, queue: queue.length, inbox: waitingFiles,
        docs: docsInbox.objects.length, docs_failed: docsFailed, // documents waiting to be read, and ones that couldn't be
        ai_job: aiJob, // the Modal backlog job, when one has run
        search, // how much of the library the search index covers
        search_job: searchJob, // the Modal transcription job, when one has run
      },
    },
    { headers: { "cache-control": "no-store" } },
  );
}
