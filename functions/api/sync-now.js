// Starts a sync when your laptop comes on (the extension asks when Chrome starts, or when you're back
// after the laptop slept or locked). Skipped while a sync is running or if one finished in the last
// 30 minutes; the hourly sync carries on as before. Needs the site's GitHub token (see the README).
import { startSync } from "../../lib/github.js";

const RECENT_MS = 30 * 60 * 1000;

export async function onRequestPost({ env }) {
  const obj = await env.MEDIA.get("data/state.json");
  const state = obj ? await obj.json().catch(() => ({})) : {};
  // A run that stopped without finishing leaves "running" behind: trust it for 6 hours at most
  if (state.running && Date.now() - (state.running.updated_at || 0) * 1000 < 6 * 3600 * 1000) {
    return Response.json({ started: false, reason: "a sync is running" });
  }
  const last = (state.last_run?.finished_at || 0) * 1000;
  if (Date.now() - last < RECENT_MS) return Response.json({ started: false, reason: "synced in the last 30 minutes" });
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return Response.json({ started: false, reason: "the site has no GitHub token" });
  let started = false;
  try { started = await startSync(env); } catch { started = false; }
  return Response.json({ started, reason: started ? "started" : "GitHub refused (check the token)" });
}
