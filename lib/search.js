// Search across everything saved, three ways at once, merged into one ranking:
//   words    full-text in D1: captions, the AI's notes, text on screen, what's said (with the second)
//   meaning  the query's embedding against each library post's "about" vector
//   looks    the same embedding against pictures and video frames (EmbeddingGemma 2 puts text and
//            images in one space, so "brown notebook" can find a frame that shows one)
// Returns post ids in order, each with why it matched. The site filters by view and category
// (functions/api/search.js); agents get the same search through functions/mcp.js.

const EMBED_MODEL = "@cf/google/embeddinggemma-2";
const RERANK_MODEL = "@cf/baai/bge-reranker-base";
// The reranker reads the query next to each of the top results and scores how well they fit;
// results it finds unrelated drop out, unless every searched word is in them, or some of the words
// are and the meaning or looks search found them too. It reads only text, so it misjudges picture
// matches (a desk setup scored 0.01 for "laptop on a desk"); a word match backed by a vector match
// outweighs it. Meaning and looks agreeing without any word isn't enough: both are noisy
const RERANK = { top: 30, drop: 0.02, timeoutMs: 2500 };
const agreed = (p) => !!p.from?.words && !!(p.from.meaning || p.from.looks);
const INDEX_DIMS = 256;
const RRF_K = 8; // reciprocal-rank fusion: a smaller K favours each list's top results
const WEIGHT = { words: 1.0, meaning: 0.7, looks: 0.6 };
// Every query is somewhat similar to everything, and the scores aren't calibrated (tuned with
// `pipeline search-eval`): a vector match counts only near the very top, standing out from the rest
// of its top 100, so word matches lead and meaning and looks add what words can't find
const MEANING = { z: 2.0, spread: 0.06, max: 10 };
const LOOKS = { z: 2.0, spread: 0.04, max: 8 };

export async function search(env, q, debug = false) {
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
    // A document has a vector per part: its best one counts
    const best = [...new Map([...near.about].reverse().map((h) => [h.post, h])).values()].sort((a, b) => b.score - a.score);
    const meaning = keep(best, near.about, MEANING);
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
  let ranked = [...posts.values()].sort((a, b) => b.score - a.score);
  const floor = (ranked[0]?.score || 0) * 0.2;
  ranked = ranked.filter((p) => p.full || p.score >= floor);

  // Rerank the top: a cross-encoder reads the query with each post's description
  const reranked = await rerank(env, q, ranked.slice(0, RERANK.top), timing, started)
    .catch((e) => ({ error: String(e?.message || e) }));
  if (Array.isArray(reranked)) ranked = [...reranked, ...ranked.slice(RERANK.top)];

  const results = ranked.slice(0, 300).map((p) => ({
    id: p.id,
    why: p.why.slice(0, 3),
    ...(debug ? { score: +p.score.toFixed(4), full: p.full || undefined, from: p.from, meaning: p.meaning, mz: p.mz && +p.mz.toFixed(2),
      looks: p.looks, lz: p.lz && +p.lz.toFixed(2), rr: p.rr != null ? +p.rr.toFixed(4) : undefined } : {}),
  }));
  return {
    q, results, ms: Date.now() - started,
    ...(debug ? { timing, raw: near && !near.error ? { about: near.about.slice(0, 15), looks: near.looks.slice(0, 25) } : null } : {}),
    ...(words?.error ? { words_error: words.error } : {}),
    ...(reranked?.error ? { rerank_error: reranked.error } : {}),
    ...(near?.error ? { meaning_error: near.error } : {}),
  };
}

// ---------- reranking ----------

const plain = (s) => String(s || "").replace(/[\u0001\u0002]/g, "");
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

// The top posts in a new order: the reranker's, blended with how they were found (so a post with
// every searched word doesn't sink on one model's say), minus the ones it finds unrelated that nothing else backs up
async function rerank(env, q, top, timing = {}, started = Date.now()) {
  if (!env.AI || top.length < 2) return null;
  const ids = top.map((p) => p.id);
  const rows = (await env.DB.prepare(`SELECT id, about FROM posts WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(",")})`)
    .bind(...ids).all()).results || [];
  const about = new Map(rows.map((r) => [r.id, r.about || ""]));
  const contexts = top.map((p) => {
    const said = p.why.find((w) => w.s);
    const text = [about.get(p.id), said ? `Matched: ${plain(said.s)}` : ""].filter(Boolean).join(" ");
    return { text: text.slice(0, 1500) || "(no description)" };
  });
  const run = env.AI.run(RERANK_MODEL, { query: q, contexts });
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("reranker took too long")), RERANK.timeoutMs));
  const res = await Promise.race([run, timeout]);
  timing.rerank = Date.now() - started;
  const scores = new Array(top.length).fill(null);
  for (const r of res?.response || []) {
    const raw = Number(r.score);
    scores[r.id] = raw < 0 || raw > 1 ? sigmoid(raw) : raw;
  }
  if (scores.every((v) => v == null)) return null;
  // Blend: the reranker's order counts most, the first ranking still counts
  const byRerank = top.map((p, i) => [i, scores[i] ?? 0]).sort((a, b) => b[1] - a[1]).map(([i]) => i);
  const blend = new Map();
  byRerank.forEach((i, r) => blend.set(i, 1.0 / (RRF_K + r)));
  top.forEach((p, i) => {
    p.rr = scores[i];
    blend.set(i, blend.get(i) + 0.6 / (RRF_K + i));
  });
  const keep = (p) => p.full || agreed(p) || p.rr == null || p.rr >= RERANK.drop;
  timing.dropped = top.filter((p) => !keep(p)).map((p) => ({ id: p.id, rr: +p.rr.toFixed(4), from: p.from }));
  return top
    .map((p, i) => [p, blend.get(i)])
    .filter(([p]) => keep(p))
    .sort((a, b) => b[1] - a[1])
    .map(([p]) => p);
}

// ---------- words (D1 full-text) ----------

// Words too common to narrow a search down (kept when they're all there is)
const STOP = new Set(("a an and are as at be but by can do for from get got has have how i if in into is it its " +
  "make me my of on or our so some that the their them then there these this to up us was we what when where " +
  "which who why will with you your look looks want need best good").split(" "));

export function terms(q) {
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

// What's said and shown counts only while a post's pictures and videos do: not when they're in the bin
// (it's kept as text, pipeline/search.py media_binned), nor for posts hidden as just for fun
export const MEDIA_COUNTS = "(kind NOT IN ('said', 'screen') OR EXISTS (SELECT 1 FROM posts p WHERE p.seq = passages.rowid / 1000 " +
  "AND p.visible = 1 AND json_extract(p.card, '$.text_only') IS NULL))";

async function findWords(db, q) {
  const { quoted, each } = terms(q);
  if (!quoted.length && !each.length) return [];
  const sql = "SELECT post_id, kind, media, start, snippet(passages, 4, char(1), char(2), '…', 14) AS snip " +
    `FROM passages WHERE passages MATCH ?1 AND ${MEDIA_COUNTS} ORDER BY rank LIMIT 200`;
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

// The meaning of each text as numbers, as the index keeps them
export async function embed(env, texts) {
  const res = await env.AI.run(EMBED_MODEL, { messages: texts.map((t) => [{ role: "user", content: t }]), dimensions: 768, encoding_format: "base64" });
  return (res?.data || []).map(({ embedding }) => {
    const head = new Float32Array(Uint8Array.from(atob(embedding), (c) => c.charCodeAt(0)).buffer).slice(0, INDEX_DIMS);
    const norm = Math.hypot(...head) || 1;
    return Array.from(head, (v) => v / norm);
  });
}

async function findNear(env, q, timing = {}, started = Date.now()) {
  if (!env.VECTORS || !env.AI) return { about: [], looks: [] };
  const [vector] = await embed(env, [`task: search result | query: ${q}`]);
  if (!vector) return { about: [], looks: [] };
  timing.embed = Date.now() - started;
  const ask = (namespace) => env.VECTORS.query(vector, { topK: 100, namespace, returnValues: false, returnMetadata: "none" });
  const [about, looks] = await Promise.all([ask("about"), ask("looks")]);
  const hits = (found) => (found.matches || []).map((m) => {
    const cut = m.id.lastIndexOf("#");
    return { post: m.id.slice(0, cut), tag: m.id.slice(cut + 1), score: m.score };
  });
  return { about: hits(about), looks: hits(looks) };
}
