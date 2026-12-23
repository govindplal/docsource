// Links you save. X and Instagram posts go to the inbox the sync fetches posts from; any other address is a
// web page, which the sync reads and the AI describes (pipeline/web.py).

import { sendRecord } from "./docs.js";

const POST = /^https?:\/\/((www|mobile|m)\.)?((fx|vx)?twitter|x|fixupx|fixvx)\.com\/(\w+|i\/web)\/status(es)?\/\d+|^https?:\/\/(www\.|m\.)?instagram\.com\/([\w.]+\/)?(p|reel|reels|tv)\/[\w-]{5,}/i;
const TRACKING = /^(utm_\w+|fbclid|gclid|igsh|igshid|mc_[ce]id|ref_src|_hsenc|_hsmi|si)$/i;

// Inbox files are read in the order they came: their names start with the time
export const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

// Every web address in a text (an app's share text has words around it)
export function linksIn(text) {
  return [...new Set((String(text || "").match(/https?:\/\/[^\s<>"'`]+/gi) || [])
    .map((l) => l.replace(/[.,;:!?\]}*]+$/, "")).map((l) => (l.includes("(") ? l : l.replace(/\)+$/, ""))))];
}

// The same page has one address: without tracking, or a place in the page
function tidy(link) {
  let u;
  try { u = new URL(link); } catch { return null; }
  if (u.username || u.password || !u.hostname.includes(".") || u.href.length > 2000) return null;
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  if (!u.hash.startsWith("#/")) u.hash = "";
  return u.href;
}

// `html` is the page as the extension sees it (one page only); without it the sync opens the page itself
export async function saveLinks(env, text, { html, title, origin } = {}) {
  const links = linksIn(text).slice(0, 500);
  const posts = links.filter((l) => POST.test(l));
  const pages = [...new Set(links.filter((l) => !POST.test(l)).map(tidy).filter((l) => l && new URL(l).origin !== origin))].slice(0, 50);
  if (posts.length) {
    await env.MEDIA.put(`inbox/${stamp()}-${crypto.randomUUID().slice(0, 8)}-links.txt`, posts.join("\n"), { httpMetadata: { contentType: "text/plain" } });
  }
  const saved = await Promise.all(pages.map(async (url) => {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url.replace(/^http:/, "https:").replace(/\/$/, ""))));
    const id = [...digest].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
    const file = pages.length === 1 && html?.size ? `docs-files/wb_${id}.${Date.now()}.html` : undefined;
    if (file) await env.MEDIA.put(file, html.stream(), { httpMetadata: { contentType: "text/html" } });
    await sendRecord(env, { id: `wb:${id}`, url, title: pages.length === 1 ? String(title || "").slice(0, 200) : "", file });
    return { id: `wb:${id}`, url };
  }));
  return { posts, pages: saved };
}
