// Someone's own Worker asks for their sync (lib/github.js): only this site can start one on GitHub. It proves itself
// with its key.

import { same } from "../../lib/agents.js";
import { cloudOf } from "../../lib/cloud.js";
import { startSync } from "../../lib/github.js";
import { libraryOf } from "../../lib/people.js";

export async function onRequestPost({ request, data: { env: site } }) {
  const who = request.headers.get("x-docsource-who") || "", key = request.headers.get("x-docsource-key") || "";
  const cloud = /^[a-f0-9]{8}$/.test(who) && (await libraryOf(site, who)) ? await cloudOf(site, who) : null;
  if (!cloud?.key || !same(cloud.key, key)) return Response.json({ error: "forbidden" }, { status: 403 });
  return Response.json({ started: await startSync({ ...site, WHO: who }) });
}
