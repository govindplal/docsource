// Collects every post link from your Instagram Saved page into a text file for docsource.
// (The Instagram data export works too and needs no script: see the README.)
//
// 1. Open https://www.instagram.com/<your username>/saved/all-posts/ on your laptop, signed in
// 2. Open the console (F12, then the Console tab). Chrome asks you to type "allow pasting" the first time
// 3. Paste this whole file and press Enter. It scrolls by itself; leave the tab open
// 4. When it finishes, instagram-saved-<date>.txt downloads. Upload it with Add on your docsource site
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
    for (const a of document.querySelectorAll('main a[href*="/p/"], main a[href*="/reel/"]')) {
      const m = (a.getAttribute("href") || "").match(/\/(?:p|reel)\/([\w-]+)/);
      if (m && !found.has(m[1])) found.set(m[1], `https://www.instagram.com/p/${m[1]}/`);
    }
  };

  let idle = 0;
  while (!stop && idle < 10) {
    const before = found.size;
    grab();
    window.scrollBy(0, Math.round(window.innerHeight * 0.85));
    await sleep(1800);
    grab();
    const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
    idle = found.size > before ? 0 : idle + (atBottom ? 1 : 0.34);
    label.textContent = `docsource: ${found.size} saved posts found${idle ? ", checking for more" : ""}`;
  }

  const blob = new Blob([[...found.values()].join("\n") + "\n"], { type: "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `instagram-saved-${new Date().toISOString().slice(0, 10)}.txt`;
  a.click();
  label.textContent = `docsource: saved ${found.size} posts to ${a.download}`;
  btn.remove();
  setTimeout(() => box.remove(), 15000);
})();
