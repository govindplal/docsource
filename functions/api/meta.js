// Your "show as" and keep/hide choices, plus the sync status line.

async function readJSON(bucket, key, fallback) {
  const obj = await bucket.get(key);
  if (!obj) return fallback;
  try { return await obj.json(); } catch { return fallback; }
}

export async function onRequestGet({ env }) {
  const [overrides, keep, groups, deleted, notSaved, state, queue, inbox, aiJob, search, searchJob] = await Promise.all([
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
  ]);
  const waitingFiles = inbox.objects.filter((o) => !o.key.startsWith("inbox/done/")).length;
  return Response.json(
    {
      overrides,
      keep, // posts you chose to keep (true) or hide (false), whatever the AI said
      groups, // posts you put in a group of your own: id → group name
      deleted: deleted.ids || [], // posts you deleted, gone for good at the next sync
      not_saved: notSaved.ids || [], // Instagram posts that aren't in your Instagram saves
      status: {
        last_run: state.last_run || null, running: state.running || null, queue: queue.length, inbox: waitingFiles,
        ai_job: aiJob, // the Modal backlog job, when one has run
        search, // how much of the library the search index covers
        search_job: searchJob, // the Modal transcription job, when one has run
      },
    },
    { headers: { "cache-control": "no-store" } },
  );
}
