// On claude.ai and chatgpt.com, once you turn it on in the popup: passes on what you typed and sent, so docsource remembers
// what you say about yourself. Only your own words, never an answer, and never in a temporary or incognito chat.

const BY = /claude\.ai$/.test(location.hostname) ? "Claude" : "ChatGPT";
const PRIVATE = /temporary-chat=true|incognito/i;
const textOf = (el) => (el.value ?? el.innerText ?? "").trim();
const boxOf = (el) => el?.closest?.('textarea, [contenteditable="true"]');
let box = null; // where you typed last

// Sent, and not only a new line: the box is empty soon after, or not there any more
function sending() {
  const from = box, text = from && textOf(from);
  if (!text || PRIVATE.test(location.href)) return;
  let tries = 0;
  const look = setInterval(() => {
    const sent = !from.isConnected || !textOf(from);
    if (sent || ++tries > 10) clearInterval(look);
    if (sent) { try { chrome.runtime.sendMessage({ type: "heard", text: text.slice(0, 20000), by: BY }).catch(() => {}); } catch { /* the extension was updated: this page has the old one until it's opened again */ } }
  }, 300);
}

document.addEventListener("input", (e) => { box = boxOf(e.target) || box; }, true);
document.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && boxOf(e.target) === box) sending(); }, true);
document.addEventListener("click", (e) => { const b = e.target.closest?.("button"); if (b && /send/i.test(`${b.ariaLabel} ${b.dataset.testid} ${b.id}`)) sending(); }, true);
