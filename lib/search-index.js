// Writing to the search database (D1): used by the sync (functions/api/search-sync.js), and by lib/docs.js
// so a note an agent saves can be found at once.

const MAX_PASSAGES = 900; // per post: passage rowids are seq * 1000 + n

// Replace each post's passages: [[kind, media, start, text], ...]
// Old passages are deleted one rowid at a time: D1 counts a rowid range on the full-text table as
// reading everything from the start of the range on, which used up the free plan's daily reads.
export async function words(env, posts) {
  if (!env.DB) throw new Error("The site has no D1 binding");
  if (!Array.isArray(posts) || posts.length > 50) throw new Error("Send up to 50 posts");
  if (!posts.length) return { posts: 0 };
  const now = Math.floor(Date.now() / 1000);
  const find = env.DB.prepare("SELECT passages AS pieces FROM posts WHERE id = ?1");
  const before = await env.DB.batch(posts.map((p) => find.bind(String(p.id))));
  const upsert = env.DB.prepare(
    "INSERT INTO posts (id, platform, passages, updated) VALUES (?1, ?2, ?3, ?4) " +
    "ON CONFLICT(id) DO UPDATE SET platform = excluded.platform, passages = excluded.passages, updated = excluded.updated RETURNING seq");
  const rows = await env.DB.batch(posts.map((p) =>
    upsert.bind(String(p.id), p.platform || null, Math.min((p.passages || []).length, MAX_PASSAGES), now)));
  const remove = env.DB.prepare("DELETE FROM passages WHERE rowid = ?1");
  const insert = env.DB.prepare("INSERT INTO passages (rowid, post_id, kind, media, start, text) VALUES (?1, ?2, ?3, ?4, ?5, ?6)");
  const statements = [];
  posts.forEach((p, k) => {
    const base = rows[k].results[0].seq * 1000;
    // A few past the recorded count too, in case an earlier write stopped halfway (deleting a
    // rowid that isn't there costs nothing)
    const fresh = Math.min((p.passages || []).length, MAX_PASSAGES);
    const old = Math.min(Math.max(before[k].results[0]?.pieces || 0, fresh) + (before[k].results[0] ? 8 : 0), MAX_PASSAGES);
    for (let n = 0; n < old; n++) statements.push(remove.bind(base + n));
    (p.passages || []).slice(0, MAX_PASSAGES).forEach(([kind, media, start, text], n) => {
      statements.push(insert.bind(base + n, String(p.id), String(kind), String(media || ""),
        typeof start === "number" ? start : null, String(text || "").slice(0, 20000)));
    });
  });
  for (let i = 0; i < statements.length; i += 400) await env.DB.batch(statements.slice(i, i + 400));
  return { posts: posts.length };
}

// Each post's short description, which search reranks its top results with, and its card: what agents
// are told about it (pipeline/search.py card)
export async function about(env, posts) {
  if (!env.DB) throw new Error("The site has no D1 binding");
  if (!Array.isArray(posts) || posts.length > 200) throw new Error("Send up to 200 posts");
  if (!posts.length) return { posts: 0 };
  const upsert = env.DB.prepare(
    "INSERT INTO posts (id, platform, about, card, category, saved_at, visible) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) " +
    "ON CONFLICT(id) DO UPDATE SET platform = excluded.platform, about = excluded.about, card = excluded.card, " +
    "category = excluded.category, saved_at = excluded.saved_at, visible = excluded.visible");
  await env.DB.batch(posts.map((p) => upsert.bind(String(p.id), p.platform || String(p.id).split(":")[0],
    String(p.about || "").slice(0, 1500), JSON.stringify(p.card || {}), String(p.category || ""),
    Math.floor(p.saved_at || 0), p.visible === false ? 0 : 1)));
  return { posts: posts.length };
}

// What each is connected to, with weights: [[id, JSON]], or [id, ""] when it's connected to nothing any more
export async function near(env, rows) {
  if (!env.DB) throw new Error("The site has no D1 binding");
  if (!Array.isArray(rows) || rows.length > 100) throw new Error("Send up to 100 rows");
  const put = env.DB.prepare("INSERT INTO near (id, others) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET others = excluded.others");
  const drop = env.DB.prepare("DELETE FROM near WHERE id = ?1");
  await env.DB.batch([env.DB.prepare("CREATE TABLE IF NOT EXISTS near (id TEXT PRIMARY KEY, others TEXT NOT NULL) WITHOUT ROWID"),
    ...rows.map(([id, others]) => (others ? put.bind(String(id), String(others)) : drop.bind(String(id))))]);
  return { rows: rows.length };
}

// Posts deleted on the site: their words and vectors go
export async function forget(env, ids, vectorIds) {
  if (!Array.isArray(ids) || ids.length > 200) throw new Error("Send up to 200 ids");
  if (env.DB && ids.length) {
    const find = env.DB.prepare("SELECT seq, passages AS pieces FROM posts WHERE id = ?1");
    const found = await env.DB.batch(ids.map((id) => find.bind(String(id))));
    const remove = env.DB.prepare("DELETE FROM passages WHERE rowid = ?1");
    const statements = [];
    found.forEach((r, k) => {
      const row = r.results[0];
      if (!row) return;
      for (let n = 0; n < Math.min(row.pieces || 0, MAX_PASSAGES); n++) statements.push(remove.bind(row.seq * 1000 + n));
      statements.push(env.DB.prepare("DELETE FROM posts WHERE id = ?1").bind(String(ids[k])));
    });
    for (let i = 0; i < statements.length; i += 400) await env.DB.batch(statements.slice(i, i + 400));
  }
  if (env.VECTORS && Array.isArray(vectorIds) && vectorIds.length) {
    for (let i = 0; i < vectorIds.length; i += 500) await env.VECTORS.deleteByIds(vectorIds.slice(i, i + 500));
  }
  return {};
}
