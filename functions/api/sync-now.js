// Starts a sync when your laptop comes on (the extension asks when Chrome starts, or when you're back
// after the laptop slept or locked). Skipped while a sync is running or if one finished in the last
// 30 minutes; the hourly sync carries on as before. Needs the site's GitHub token (see the README).
import { syncSoon } from "../../lib/github.js";

export async function onRequestPost({ data: { env } }) {
  return Response.json(await syncSoon(env));
}
