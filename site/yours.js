// Your data: everything in one ZIP, made here in the browser so it costs the site nothing, and for someone the owner let
// in, deleting all of it (lib/cloud.js leave)

// ---------- a ZIP, without compression: text is small, and this is all it takes ----------
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc = (bytes) => { let c = ~0; for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };
export function zip(files) { // [{ name, text }]
  const enc = new TextEncoder(), parts = [], index = [];
  let at = 0;
  const head = (sig, rest) => { // rest: [bytes, value] pairs
    const size = 4 + rest.reduce((n, [b]) => n + b, 0), v = new DataView(new ArrayBuffer(size));
    v.setUint32(0, sig, true);
    let i = 4;
    for (const [b, x] of rest) { if (b === 2) v.setUint16(i, x, true); else v.setUint32(i, x, true); i += b; }
    return new Uint8Array(v.buffer);
  };
  const put = (...some) => { for (const s of some) { parts.push(s); at += s.length; } };
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.text);
    const same = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, crc(data)], [4, data.length], [4, data.length], [2, name.length], [2, 0]]; // 0x800: names in UTF-8
    index.push(head(0x02014b50, [[2, 20], ...same, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]), name);
    put(head(0x04034b50, same), name, data);
  }
  const start = at;
  put(...index);
  put(head(0x06054b50, [[2, 0], [2, 0], [2, files.length], [2, files.length], [4, at - start], [4, start], [2, 0]]));
  return new Blob(parts, { type: "application/zip" });
}

const README = `Everything docsource has of yours in words

saves.md          your saves, to read
saves.json        the same with everything docsource knows about each one
documents/        the full text of your documents and saved articles
memory.md, .json  what it remembers about you
working-on.json   what you're working on, and what you said you'd do
choices.json      your tags, lists, rules, connections and what's in the bin
chats/            your latest 30 chats

Pictures and videos aren't in here. saves.json has the original address of each post
`;

export function makeYours({ $, esc, state, getJSON, postJSON, trouble, sure, titleOf, media }) {
  let busy = "", done = "";
  const draw = () => { if (state.panel === "yours") $("#panel-body").innerHTML = html(); };
  const say = (text) => { busy = text; draw(); };

  const html = () => `<section><h3>Take it with you</h3>
      <p>A ZIP with your saves, documents, notes, memory, lists and latest chats, as plain text and JSON that other apps can read. Pictures and videos aren't in it</p>
      <button class="btn primary" type="button" data-download${busy || state.partial ? " disabled" : ""}>Download everything as text</button>
      <p class="form-msg" role="status">${esc(busy || done)}</p></section>
    ${state.me.owner ? "" : `<section><h3>Delete everything</h3><p>Your library, memory and chats are deleted from your Cloudflare account, and docsource forgets you. This can't be undone, so download them first if you want to keep anything. Afterwards, cancel the docsource token at Cloudflare, and the one at Modal if you connected it</p>
      <button class="btn" type="button" data-leave${busy ? " disabled" : ""}>Delete my docsource</button></section>`}`;

  const safe = (s, n) => String(s || "Untitled").normalize("NFKC").replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, n) || "Untitled";
  const date = (s) => (s ? new Date(s * 1000).toISOString().slice(0, 10) : "");

  async function download() {
    done = "";
    say("Collecting it…");
    try {
      const [meta, memory, working, { chats }] = await Promise.all([getJSON("/api/meta"), getJSON("/api/memory?all=1"), getJSON("/api/doing"), getJSON("/api/chat")]);
      const { status, chat, modal, me, ...choices } = meta, { key, ...on } = working;
      const json = (name, v) => ({ name, text: JSON.stringify(v, null, 2) });
      const files = [{ name: "README.txt", text: README }, json("saves.json", state.items), json("choices.json", choices), json("memory.json", memory), json("working-on.json", on),
        { name: "memory.md", text: `# What docsource remembers\n\n${memory.memories.filter((m) => !m.replaced_by).map((m) => `- ${m.text} (${m.at}${m.project ? `, ${m.project}` : ""})`).join("\n")}\n` },
        { name: "saves.md", text: `# My saves\n\n${state.items.map((it) => `## ${titleOf(it).replace(/\s+/g, " ")}\n${[date(it.saved_at) && `Saved ${date(it.saved_at)}`, it.ai?.category, it.url].filter(Boolean).join(", ")}\n\n${it.ai?.content || it.ai?.summary || it.text || ""}\n`).join("\n")}` }];
      // A few at a time. One that can't be read is named at the end, and doesn't stop the rest
      const todo = [...state.items.filter((it) => it.doc?.text).map((it) => ({ name: (n) => `documents/${safe(it.doc.title, 80)}${n ? ` ${n + 1}` : ""}.md`, get: async () => { const r = await fetch(media(it.doc.text)); if (!r.ok) throw new Error(r.status); return r.text(); } })),
        ...chats.map((c) => ({ name: (n) => `chats/${safe(c.title, 80)}${n ? ` ${n + 1}` : ""}.json`, get: async () => JSON.stringify(await getJSON(`/api/chat?id=${encodeURIComponent(c.id)}`), null, 2) }))];
      const names = new Map(), missing = [], total = todo.length;
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let t; (t = todo.shift());) {
          const key = t.name(0).toLowerCase(), n = names.get(key) || 0;
          names.set(key, n + 1);
          try { files.push({ name: t.name(n), text: await t.get() }); } catch { missing.push(t.name(n)); }
          if (todo.length % 20 === 0) say(`Reading ${(total - todo.length).toLocaleString()} of ${total.toLocaleString()} documents and chats…`);
        }
      }));
      if (missing.length) files.push({ name: "MISSING.txt", text: `These couldn't be read. Try again later\n\n${missing.join("\n")}\n` });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(zip(files));
      a.download = `docsource ${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60e3);
      done = missing.length ? `Downloaded, without ${missing.length} that couldn't be read. MISSING.txt names them` : "Downloaded";
    } catch (e) { trouble("Couldn't download it", e); }
    say("");
  }

  async function leave() {
    if (!(await sure("Delete your docsource?", `All ${state.items.length.toLocaleString()} saves, your memory and your chats are gone for good. What you saved stays on X, Instagram and wherever it came from`, "Delete everything"))) return;
    say("Deleting… Keep this open");
    try {
      for (let r = {}; !r.left; ) r = await postJSON("/api/cloud", { leave: true });
      location.assign("/logout");
    } catch (e) { trouble("It stopped before the end. Press it again to go on", e); say(""); }
  }

  $("#panel").addEventListener("click", (e) => {
    if (e.target.closest("[data-download]")) download();
    if (e.target.closest("[data-leave]")) leave();
  });
  return { html };
}
