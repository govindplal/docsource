// Saving from a phone. Installed on Android, docsource is in the share menu and opens
// /share?title=…&text=…&url=…; an iPhone Shortcut opens the same address. It saves the link, starts a sync
// (the AI reads the page within a few minutes) and says so on a small page.

import { esc, page } from "../lib/page.js";
import { startSync } from "../lib/github.js";
import { saveLinks } from "../lib/pages.js";

export async function onRequestGet({ request, data: { env }, waitUntil }) {
  const url = new URL(request.url);
  const get = (k) => (url.searchParams.get(k) || "").slice(0, 4000);
  // A share comes from the phone itself. A link on another website mustn't save things by being tapped
  const from = request.headers.get("sec-fetch-site");
  if (from && !["none", "same-origin"].includes(from)) {
    return page(`<h1>Save this to docsource?</h1><p class="why">${esc(get("url") || get("text"))}</p><div class="row"><a class="btn go" href="${esc(url.pathname + url.search)}">Save</a><a class="btn" href="/">Don't save</a></div>`);
  }
  const { posts, pages } = await saveLinks(env, `${get("url")}\n${get("text")}\n${get("title")}`, { title: get("title"), origin: url.origin });
  if (!posts.length && !pages.length) {
    return page(`<h1>There's no link in that</h1><p>Share a web page, or a post from X or Instagram</p><div class="row"><a class="btn" href="/">Open docsource</a></div>`, 400);
  }
  waitUntil(startSync(env).catch(() => {}));
  const what = pages[0] ? new URL(pages[0].url).hostname.replace(/^www\./, "") : "The post";
  return page(`<h1>Saved</h1><p>${esc(get("title") || what)}</p><p class="why">The AI reads it now, and it's in your library in a few minutes. You can go back</p>
<div class="row"><a class="btn go" href="/">Open docsource</a></div>`);
}
