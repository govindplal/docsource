// Collects every post link from your X bookmarks into a text file for docsource.
//
// 1. Open https://x.com/i/bookmarks on your laptop, signed in
// 2. Open the console (F12, then the Console tab). Chrome asks you to type "allow pasting" the first time
// 3. Paste this whole file and press Enter. It scrolls by itself; leave the tab open
// 4. When it finishes, x-bookmarks-<date>.txt downloads. Upload it with Add on your docsource site
//
// It only reads links already on the page and sends nothing anywhere.

(async () => {
  const found = new Map();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let stop = false;

  const box = document.createElement("div");
  box.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:99999;background:#191C21;color:#fff;" +
    "font:14px/1.4 system-ui,sans-serif;padding:12px 14px;border-radius:8px;display:flex;gap:12px;align-items:center";
  const label = document.createElement("span");
  const btn = document.createElement("button");
  btn.textContent = "Stop and save";
  btn.style.cssText = "font:inherit;border:0;border-radius:6px;padding:4px 10px;cursor:pointer";
  btn.onclick = () => { stop = true; };
  box.append(label, btn);
  document.body.append(box);

  const grab = () => {
    for (const article of document.querySelectorAll("article")) {
      // The first timestamp link in a post is the post itself (later ones belong to quoted posts)
      const time = article.querySelector('a[href*="/status/"] time');
      const href = time?.closest("a")?.getAttribute("href") || "";
      const m = href.match(/^\/([^/]+)\/status\/(\d+)/);
      if (m && !found.has(m[2])) found.set(m[2], `https://x.com/${m[1]}/status/${m[2]}`);
    }
  };

  let idle = 0;
  while (!stop && idle < 10) {
    const before = found.size;
    grab();
    window.scrollBy(0, Math.round(window.innerHeight * 0.85));
    await sleep(1400);
    grab();
    const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
    idle = found.size > before ? 0 : idle + (atBottom ? 1 : 0.34);
    label.textContent = `docsource: ${found.size} bookmarks found${idle ? ", checking for more" : ""}`;
  }

  const blob = new Blob([[...found.values()].join("\n") + "\n"], { type: "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `x-bookmarks-${new Date().toISOString().slice(0, 10)}.txt`;
  a.click();
  label.textContent = `docsource: saved ${found.size} bookmarks to ${a.download}`;
  btn.remove();
  setTimeout(() => box.remove(), 15000);
})();
