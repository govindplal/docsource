// Your own Cloudflare account, which docsource needs before anything opens, and your own Modal, which it doesn't
// (functions/api/cloud.js). Later this page is under ⋯ → Your own accounts.

import { bones, esc } from "./loading.js";

// Opens Cloudflare's own form for a new token, filled in with what docsource needs
const TOKEN_FORM = `https://dash.cloudflare.com/?to=/:account/api-tokens&name=docsource&permissionGroupKeys=${encodeURIComponent(JSON.stringify(
  [["workers_scripts", "edit"], ["workers_r2", "edit"], ["d1", "edit"], ["vectorize", "edit"], ["account_settings", "read"]].map(([key, type]) => ({ key, type }))))}`;
const page = document.querySelector("#connect");
let shown = "", timer = null;

const link = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`;
const wrong = (x) => (x.state === "problem" ? `<p class="problem" role="alert">${esc(x.why)}</p>` : "");
const paste = (id, name, label, verb, more = "") => `<form id="${id}" class="paste"><label class="field"><span>${label}</span><input name="${name}" type="password" autocomplete="off" required></label>${more}
  <button class="btn primary">${verb}</button><p class="form-msg" role="status"></p></form>`;
const steps = (list) => `<ol class="steps">${list.map((s) => `<li>${s}</li>`).join("")}</ol>`;
const cloudflare = () => steps([
  `${link("https://dash.cloudflare.com/sign-up", "Create a free Cloudflare account")}, or ${link("https://dash.cloudflare.com/login", "sign in")} if you have one`,
  `${link("https://dash.cloudflare.com/?to=/:account/r2/overview", "Switch on storage")}. It asks for a payment card, and the first 10 GB are free. Past that Cloudflare charges the card`,
  `${link(TOKEN_FORM, "Make a token")}. The form is filled in for you: go through it, create the token and copy it. Check that Vectorize is in the list with Edit, and add it if it isn't`,
  `Paste it here${paste("cloudflare", "token", "The token", "Connect Cloudflare", '<label class="field" data-need hidden><span>Your account ID, from the address when you\'re at dash.cloudflare.com</span><input name="account" autocomplete="off"></label>')}`,
]) + '<p class="hint">docsource keeps the token, to bring in what you save and to stay up to date. It opens only what docsource uses in your account, but whoever runs this docsource could use it too. You can cancel it at Cloudflare at any time</p>';
const modal = () => steps([
  `${link("https://modal.com/signup", "Create a Modal account")}, or sign in if you have one`,
  `${link("https://modal.com/settings/tokens", "Make a new token")} and copy everything it shows`,
  `Paste it here${paste("modal", "modal", "The token, both parts", "Connect Modal")}`,
]);
const change = (x, name, how) => (x.state === "problem" ? how() : `<details><summary>Change the ${name} token</summary>${how()}</details>`);

function html({ cloudflare: cf, modal: md }) {
  if (cf.state === "leaving") return `<h1>Deleting your docsource</h1><p class="lede">It stopped before the end, so some of it is still in your Cloudflare account</p><button class="btn primary" type="button" data-leave>Delete the rest</button><p class="form-msg" role="status"></p>`;
  if (cf.state === "setting up" && !cf.live) return `<h1>Setting up your library</h1><p class="lede" role="status">It's being made in your own account, which takes about 5 minutes. You can close this and come back</p>${bones(2)}`;
  if (!cf.live) return `<h1>Connect your Cloudflare account</h1><p class="lede">Your library lives in an account of your own, on its free plan: 10 GB of files, your own search and your own AI every day. docsource opens once it's connected</p>${wrong(cf)}${cloudflare()}`;
  const gpu = `<section><h2>Modal, if you like</h2>${md.state === "setting up" ? `<p role="status">Setting it up. The first time takes about 10 minutes, and you can use docsource meanwhile</p>${bones(2)}`
    : `<p>${md.live ? "Connected. When a caption doesn't say it all, the AI watches the post on your own GPU credits, a batch at a time, and does your rules" : "With it, the AI watches the saves whose caption doesn't say it all on your own GPU credits, which leaves your free daily AI for search and chat. Rules, which sort new saves the way you showed the AI once, need it. Everything else works without it, and you can do this later, from the menu"}</p>
      ${wrong(md)}${md.live ? change(md, "Modal", modal) : `<details><summary>Connect Modal</summary>${modal()}</details>`}`}</section>`;
  const token = `<section>${wrong(cf)}${cf.state === "setting up" ? '<p role="status">Changing the Cloudflare token</p>' : change(cf, "Cloudflare", cloudflare)}</section>`;
  return `<h1>Your library is ready</h1><p class="lede">It's in your own Cloudflare account, on your own free plan</p>
    <a class="btn primary" href="/">Open your library</a>${cf.state === "problem" ? token + gpu : gpu + token}`;
}

function show(plan) {
  const now = JSON.stringify(plan);
  if (now !== shown) { shown = now; page.innerHTML = html(plan); } // the same as before: a form they're filling in stays
  clearTimeout(timer);
  if ([plan.cloudflare, plan.modal].some((p) => p.state === "setting up")) timer = setTimeout(load, 6000);
}
async function ask(body) {
  const r = await fetch("/api/cloud", body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const said = await r.json();
  if (r.status === 401 || (r.status === 403 && !body)) location.assign("/"); // signed out, or the owner's
  if (!r.ok) throw Object.assign(new Error(said.error), { need: said.need });
  return said;
}
async function load() {
  try { show(await ask()); } catch (e) {
    if (shown) timer = setTimeout(load, 6000); // it stays as it was, and tries again
    else page.innerHTML = `<h1>This didn't load</h1><p class="lede">${esc(e.message)}</p><a class="btn primary" href="/connect">Try again</a>`;
  }
}
page.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector("button"), say = e.target.querySelector(".form-msg");
  btn.disabled = true;
  say.textContent = "Checking…";
  try { show(await ask(Object.fromEntries(new FormData(e.target)))); } catch (err) {
    if (err.need) e.target.querySelector("[data-need]").hidden = false;
    say.textContent = err.message;
    btn.disabled = false;
  }
});
page.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-leave]");
  if (!btn) return;
  const say = page.querySelector(".form-msg");
  btn.disabled = true;
  say.textContent = "Deleting… Keep this open";
  try { while (!(await ask({ leave: true })).left); location.assign("/logout"); } catch (err) { say.textContent = err.message; btn.disabled = false; }
});
load();
