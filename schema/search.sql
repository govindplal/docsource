-- The search database (D1, "docsource"). Words only: vectors live in Vectorize.
-- A post's passages have rowids seq * 1000 + n, so they can be replaced with one range delete.
CREATE TABLE IF NOT EXISTS posts (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,      -- "ig:ABC" or "x:123"
  platform TEXT,
  passages INTEGER NOT NULL DEFAULT 0,
  updated INTEGER,
  about TEXT                    -- short description for the reranker
);

-- kind: caption, notes (the AI's title, summary, content, tags, place), screen (text on screen),
-- said (what's said: media is the video's name in the post, start its second)
CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(
  post_id UNINDEXED, kind UNINDEXED, media UNINDEXED, start UNINDEXED, text,
  tokenize = 'porter unicode61 remove_diacritics 2'
);

-- about: the post's short description (title, summary, labels, a little of the caption and
-- speech), which search reranks its top results with. On a database made before it existed:
-- ALTER TABLE posts ADD COLUMN about TEXT;
