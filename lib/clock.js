// What someone's own Worker starts with (pipeline/own.py): the site's functions, compiled, and a clock, so nothing of
// theirs waits for the owner's Modal. Cloudflare rings it every 10 minutes: it thinks over what it was told, a batch
// each time, to stay inside the free plan's CPU time, and starts their sync once an hour.

import site from "./index.js";

export default {
  fetch: site.fetch,
  async scheduled({ scheduledTime }, env, ctx) {
    const said = encodeURIComponent(JSON.stringify({ key: env.KEY, who: env.WHO }));
    for (const op of new Date(scheduledTime).getUTCMinutes() < 10 ? ["sync", "think"] : ["think"]) {
      const r = await site.fetch(new Request(`${env.HOME}/api/search-sync`, { method: "POST", headers: { "x-docsource-site": said }, body: JSON.stringify({ op }) }), env, ctx);
      if (!r.ok) console.log(`${op} answered ${r.status}`);
    }
  },
};
