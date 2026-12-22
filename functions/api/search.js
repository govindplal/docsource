// Search across everything saved, three ways at once, merged into one ranking:
//   words    full-text in D1: captions, the AI's notes, text on screen, what's said (with the second)
//   meaning  the query's embedding against each library post's "about" vector
//   looks    the same embedding against pictures and video frames (EmbeddingGemma 2 puts text and
//            images in one space, so "brown notebook" can find a frame that shows one)
// Returns post ids in order, each with why it matched. The site filters by view and category.

const EMBED_MODEL = "@cf/google/embeddinggemma-2";
const INDEX_DIMS = 256;
const RRF_K = 8; // reciprocal-rank fusion: a smaller K favours each list's top results
const WEIGHT = { words: 1.0, meaning: 0.7, looks: 0.6 };
// Every query is somewhat similar to everything, and the scores aren't calibrated (tuned with
// `pipeline search-eval`): a vector match counts only near the very top, standing out from the rest
// of its top 100, so word matches lead and meaning and looks add what words can't find
const MEANING = { z: 2.0, spread: 0.06, max: 10 };
const LOOKS = { z: 2.0, spread: 0.04, max: 8 };

const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 300);
  const debug = url.searchParams.has("debug");
  if (!q) return json({ q, results: [] });
  if (!env.DB) return json({ q, results: [], error: "Search isn't set up yet" }, 503);

  const started = Date.now();
  const timing = {};
  const timed = (name, promise) => promise.finally(() => { timing[name] = Date.now() - started; });
  const [words, near] = await Promise.all([
    timed("words", findWords(env.DB, q)).catch((e) => ({ error: String(e?.message || e) })),
    timed("near", findNear(env, q, timing, started)).catch((e) => ({ error: String(e?.message || e) })),
  ]);

  const posts = new Map();
  const add = (id, list, rank, why) => {
    let p = posts.get(id);
    if (!p) posts.set(id, (p = { id, score: 0, why: [], from: {} }));
    p.score += WEIGHT[list] / (RRF_K + rank);
    p.from[list] = rank + 1;
    if (why) p.why.push(why);
    return p;
  };

  // Words: one entry per post, in the order of its best passage, plus a timed moment if there is one
  if (Array.isArray(words)) {
    const rank = new Map();
    for (const row of words) {
      const why = { k: row.kind, s: row.snip, ...(row.media ? { m: row.media } : {}), ...(row.start != null ? { t: row.start } : {}) };
      if (!rank.has(row.post_id)) {
        rank.set(row.post_id, rank.size);
        const p = add(row.post_id, "words", rank.size - 1, why);
        if (row.partial) p.score -= 0.4 * WEIGHT.words / (RRF_K + rank.size - 1); // only some of the words
        else p.full = true; // every word is there: always shown
      } else {
        const p = posts.get(row.post_id);
        if (why.t != null && !p.why.some((w) => w.t != null) && p.why.length < 3) p.why.push(why);
      }
    }
  }

  // Meaning and looks
  if (near && !near.error) {
    const keep = (hits, all, rule) => {
      if (!hits.length) return [];
      const scores = all.map((h) => h.score);
      const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
      const sd = Math.sqrt(scores.reduce((a, b) => a + (b - mean) ** 2, 0) / scores.length) || 1;
      const best = hits[0].score;
      hits.forEach((h) => { h.z = (h.score - mean) / sd; });
      return hits.filter((h) => h.z >= rule.z && h.score >= best - rule.spread).slice(0, rule.max);
    };
    const meaning = keep(near.about, near.about, MEANING);
    meaning.forEach((h, i) => { const p = add(h.post, "meaning", i, null); p.meaning = h.score; p.mz = h.z; });
    const looks = [];
    const seen = new Set();
    for (const h of near.looks) {
      if (seen.has(h.post)) continue;
      seen.add(h.post); // the best picture or frame of each post
      looks.push(h);
    }
    keep(looks, near.looks, LOOKS).forEach((h, i) => {
      const why = h.tag.startsWith("f")
        ? { k: "seen", m: h.tag.slice(1).split("@")[0], t: Number(h.tag.split("@")[1]) }
        : { k: "picture", m: h.tag.slice(1) };
      const p = add(h.post, "looks", i, why);
      p.looks = h.score;
      p.lz = h.z;
    });
  }

  // Posts with every word always show; long tails of weaker matches don't help: those need at
  // least a fifth of the best score
  const ranked = [...posts.values()].sort((a, b) => b.score - a.score);
  const floor = (ranked[0]?.score || 0) * 0.2;
  const results = ranked.filter((p) => p.full || p.score >= floor).slice(0, 300).map((p) => ({
    id: p.id,
    why: p.why.slice(0, 3),
    ...(debug ? { score: +p.score.toFixed(4), from: p.from, meaning: p.meaning, mz: p.mz && +p.mz.toFixed(2),
      looks: p.looks, lz: p.lz && +p.lz.toFixed(2) } : {}),
  }));
  return json({
    q, results, ms: Date.now() - started,
    ...(debug ? { timing, raw: near && !near.error ? { about: near.about.slice(0, 15), looks: near.looks.slice(0, 25) } : null } : {}),
    ...(words?.error ? { words_error: words.error } : {}),
    ...(near?.error ? { meaning_error: near.error } : {}),
  });
}

// ---------- words (D1 full-text) ----------

// Words too common to narrow a search down (kept when they're all there is)
const STOP = new Set(("a an and are as at be but by can do for from get got has have how i if in into is it its " +
  "make me my of on or our so some that the their them then there these this to up us was we what when where " +
  "which who why will with you your look looks want need best good").split(" "));

function terms(q) {
  const phrases = [];
  const rest = q.replace(/"([^"]+)"/g, (_, p) => { phrases.push(p); return " "; });
  const all = (rest.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) || []).slice(0, 12);
  const meaningful = all.filter((w) => !STOP.has(w));
  const words = meaningful.length ? meaningful : all;
  const quoted = phrases.map((p) => `"${p.replace(/"/g, " ").trim()}"`).filter((p) => p.length > 2);
  // Prefix matches only for longer words: "ai" shouldn't find "aim" and "air"
  const each = words.map((w) => (w.length >= 4 ? `"${w}"*` : `"${w}"`));
  return { quoted, each };
}

async function findWords(db, q) {
  const { quoted, each } = terms(q);
  if (!quoted.length && !each.length) return [];
  const sql = "SELECT post_id, kind, media, start, snippet(passages, 4, char(1), char(2), '…', 14) AS snip " +
    "FROM passages WHERE passages MATCH ?1 ORDER BY rank LIMIT 200";
  const all = (await db.prepare(sql).bind([...quoted, ...each].join(" ")).all()).results || [];
  // Few posts have every word: add the best of the ones that have some, after them
  const postsFound = new Set(all.map((r) => r.post_id)).size;
  if (postsFound < 12 && each.length > 1) {
    const some = (await db.prepare(sql.replace("LIMIT 200", "LIMIT 40")).bind([...quoted, `(${each.join(" OR ")})`].join(" ")).all()).results || [];
    all.push(...some.map((r) => ({ ...r, partial: true })));
  }
  return all;
}

// ---------- meaning and looks (Vectorize) ----------

async function findNear(env, q, timing = {}, started = Date.now()) {
  if (!env.VECTORS || !env.AI) return { about: [], looks: [] };
  const res = await env.AI.run(EMBED_MODEL, {
    messages: [[{ role: "user", content: `task: search result | query: ${q}` }]],
    dimensions: 768, encoding_format: "base64",
  });
  const b64 = res?.data?.[0]?.embedding;
  if (!b64) return { about: [], looks: [] };
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const full = new Float32Array(bytes.buffer);
  const head = full.slice(0, INDEX_DIMS);
  const norm = Math.hypot(...head) || 1;
  const vector = Array.from(head, (v) => v / norm);
  timing.embed = Date.now() - started;
  const ask = (namespace) => env.VECTORS.query(vector, { topK: 100, namespace, returnValues: false, returnMetadata: "none" });
  const [about, looks] = await Promise.all([ask("about"), ask("looks")]);
  const hits = (found) => (found.matches || []).map((m) => {
    const cut = m.id.lastIndexOf("#");
    return { post: m.id.slice(0, cut), tag: m.id.slice(cut + 1), score: m.score };
  });
  return { about: hits(about), looks: hits(looks) };
}
