// A sync, unless one is running, was just asked for, or finished less than `quiet` ago (then the next
// hourly one will do)
export async function syncSoon(env, quiet = 30 * 60e3) {
  const obj = await env.MEDIA.get("data/state.json");
  const state = obj ? await obj.json().catch(() => ({})) : {};
  // A run that stopped without finishing leaves "running" behind: trust it for 6 hours at most
  if (state.running && Date.now() - (state.running.updated_at || 0) * 1000 < 6 * 3600e3) return { started: false, reason: "a sync is running" };
  if (Date.now() - (state.last_run?.finished_at || 0) * 1000 < quiet) return { started: false, reason: `synced in the last ${quiet / 60e3} minutes` };
  if (!env.KEY && (!env.GITHUB_TOKEN || !env.GITHUB_REPO)) return { started: false, reason: "the site has no GitHub token" };
  // GitHub takes a minute to begin, and many documents can arrive in that minute
  const asked = await env.MEDIA.head("data/sync_asked.json");
  if (asked && Date.now() - asked.uploaded.getTime() < 5 * 60e3) return { started: false, reason: "a sync is about to start" };
  await env.MEDIA.put("data/sync_asked.json", "{}");
  const started = await startSync(env).catch(() => false);
  return { started, reason: started ? "started" : "GitHub refused (check the token)" };
}

// Starts a sync of this library alone (everyone has their own, .github/workflows/sync.yml), when the site has a GitHub
// token (GITHUB_TOKEN, GITHUB_REPO). Someone's own Worker has none, so it asks the site (functions/api/start.js)
export async function startSync(env) {
  if (!env.KEY) return dispatch(env, "sync.yml", { who: env.WHO || "owner" });
  const res = await fetch(`${env.HOME}/api/start`, { method: "POST", headers: { "x-docsource-who": env.WHO, "x-docsource-key": env.KEY } });
  return res.ok && (await res.json()).started;
}

export async function dispatch(env, workflow, inputs) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return false;
  const res = await fetch(
    `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.GITHUB_TOKEN}`,
        accept: "application/vnd.github+json",
        "user-agent": "docsource",
        "x-github-api-version": "2022-11-28",
      },
      body: JSON.stringify({ ref: env.GITHUB_BRANCH || "main", inputs }),
    },
  );
  return res.status === 204;
}
