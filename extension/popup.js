const $ = (id) => document.getElementById(id);
const ask = (msg) => chrome.runtime.sendMessage(msg);

function ago(ts) {
  if (!ts) return "";
  const s = (Date.now() - ts) / 1000;
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
  if (s < 172800) return `${Math.round(s / 3600)} hours ago`;
  return `${Math.round(s / 86400)} days ago`;
}

async function render() {
  const st = await ask({ type: "get-state" });
  const s = st.settings, x = st.status || {};
  $("open").href = s.site;
  if (document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "SELECT") {
    $("ig-user").value = s.igUser || "";
    $("site").value = s.site;
    $("auto").checked = !!s.auto;
    $("every").value = String(s.everyHours);
  }
  $("listen").checked = st.listening;
  const parts = [];
  if (x.importing) parts.push(`Importing from ${x.importing === "x" ? "X" : "Instagram"}: ${x.importCount || 0} found so far`);
  else if (x.checkingSince) parts.push("Checking your bookmarks and Saved page now");
  if (st.pending) parts.push(`${st.pending} post${st.pending === 1 ? "" : "s"} waiting to be sent`);
  if (x.lastSentAt) parts.push(`Last sent ${x.lastSentCount} post${x.lastSentCount === 1 ? "" : "s"} ${ago(x.lastSentAt)}, ${x.totalSent || 0} in all`);
  else if (!parts.length) parts.push("Nothing sent yet");
  if (x.lastCheckAt && !x.checkingSince) parts.push(`Last checked ${ago(x.lastCheckAt)}`);
  if (x.syncAskedAt) parts.push(`Asked for a sync ${ago(x.syncAskedAt)} (${x.syncAskedWhy}): ${x.syncStarted ? "started" : x.syncNote}`);
  $("status").textContent = parts.join(". ");
  $("error").hidden = !x.error;
  $("error").textContent = x.error || "";
  $("send").hidden = !st.pending;
}

$("page").onclick = async () => {
  $("page").disabled = true;
  $("page-msg").textContent = "Saving…";
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const r = await ask({ type: "save-page", tab: { id: tab.id, url: tab.url, title: tab.title } });
  $("page-msg").textContent = r?.error || "Saved. The AI reads it now, and it's in your library in a few minutes";
  $("page").disabled = !r?.error;
};
// Chrome only asks while you're pressing something, so it's asked here and not in the background
$("listen").onchange = async (e) => {
  const on = e.target.checked;
  const may = !on || await chrome.permissions.request({ origins: ["https://claude.ai/*", "https://chatgpt.com/*"] });
  if (may) await ask({ type: "listen", on });
  render();
};
$("check").onclick = async () => { await ask({ type: "check-now" }); render(); };
$("send").onclick = async () => { await ask({ type: "send-now" }); render(); };
$("import-x").onclick = async () => { await ask({ type: "import", platform: "x" }); render(); };
$("import-ig").onclick = async () => {
  const r = await ask({ type: "import", platform: "ig" });
  if (r?.error) { $("error").hidden = false; $("error").textContent = r.error; }
};
$("save").onclick = async () => {
  const site = $("site").value.trim().replace(/\/+$/, "") || "https://docsource.pages.dev";
  await ask({ type: "save-settings", settings: {
    igUser: $("ig-user").value.trim().replace(/^@/, ""),
    site,
    auto: $("auto").checked,
    everyHours: Number($("every").value) || 3,
  } });
  $("save").textContent = "Saved";
  setTimeout(() => { $("save").textContent = "Save settings"; }, 1500);
  render();
};

render();
setInterval(render, 2000);
