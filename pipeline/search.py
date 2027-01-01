"""Search: words in D1 (full-text), meaning and pictures in Vectorize.

Every saved post (hidden ones too) is searchable by its words: the caption, the AI's notes, the
text on screen and what's said, with the second it's said at. Posts in the library (not hidden)
also get vectors from EmbeddingGemma 2: one for what the post is about, and, for posts shown as
media, one per picture and about 8 frames per video, picked at scene changes. Posts the AI turned
into text get only the first: their value is in their words.

The sync runs this after sorting, as an incremental step that picks up where it stopped. It
writes to D1 and Vectorize through the site's /api/search-sync, with the same one-run R2 key the
sorting uses, so the sync needs no Cloudflare token.

R2 layout:
  search/state.json                    what's indexed, so a run only redoes what changed
  search/meaning.npz                   what each save is about, packed, to weigh connections (weights.py)
  search/segments/<platform>_<id>.json what's said, with times, per video (Modal job or the sync)
  search/vectors/<platform>_<id>.json  full-size (768) copies of the post's vectors, so the index
                                       can change size later without embedding everything again
  media/<platform>/<id>/frames/...     the frames picked for search, shown next to results
"""
from __future__ import annotations

import base64
import hashlib
import json
import math
import re
import shutil
import struct
import subprocess
import tempfile
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path

import requests

from . import config, docs, media as mediautil, sorting, weights
from .store import Store

VERSION = 1           # bump to rebuild everything
FRAMES_VERSION = 1    # bump to pick video frames again
LAYOUT_VERSION = 2    # bump to send every vector to Vectorize again (from the R2 copies, no new embeddings)
# Vectorize namespaces: a post's meaning, and what it looks like (pictures, frames), searched separately
# (a document's parts, c0, c1…, are about meaning too)
def namespace_of(tag: str) -> str:
    return "about" if tag == "p" or tag.startswith("c") else "looks"


DOC_VECTORS_LIMIT = 18000  # Vectorize's free plan holds about 19,500 of these: past this, documents get one each
FULL_DIMS = 768       # what's kept in R2
INDEX_DIMS = 256      # what goes into Vectorize (Matryoshka: the first 256, renormalised)
FRAME_SIDE = 512      # pixels, longest side of a frame or picture sent for embedding
WINDOW_SECONDS = 12   # what's said is indexed in windows about this long (so results open close to the moment)
MAX_PASSAGE = 20000   # characters per passage
MAX_PASSAGES = 900    # per post (rowids are seq * 1000 + n)
EMBED_BATCH = 6       # inputs per embedding request
WORDS_BATCH = 20      # posts per D1 request
ABOUT_BATCH = 100     # posts per request for the reranker's text
VECTOR_BATCH = 200    # vectors per Vectorize request
MAX_TRANSCRIBE_PER_RUN = 60  # library posts with video and nothing transcribed yet (the Modal job does the backlog)


def log(msg: str) -> None:
    print(msg, flush=True)


def safe_name(item_id: str) -> str:
    return item_id.replace(":", "_", 1)


def segments_key(item_id: str) -> str:
    return f"search/segments/{safe_name(item_id)}.json"


def vectors_key(item_id: str) -> str:
    return f"search/vectors/{safe_name(item_id)}.json"


def _hash(*parts) -> str:
    return hashlib.sha1(json.dumps(parts, ensure_ascii=False, sort_keys=True, default=str).encode()).hexdigest()[:16]


# ---------- which posts get what (the same rules as the site) ----------

def site_state(store: Store) -> dict:
    return {
        "keep": store.get_json("data/keep.json", {}) or {},
        "overrides": store.get_json("data/overrides.json", {}) or {},
        "not_saved": set((store.get_json("data/not_saved.json", None) or {}).get("ids") or []),
        "deleted": set((store.get_json("data/deleted.json", None) or {}).get("ids") or []),
        "bin": set(((store.get_json("data/bin.json", None) or {}).get("ids") or {}).keys()),
        "tags": store.get_json("data/tags.json", {}) or {},
    }


def tags_of(item: dict, st: dict | None) -> list[str]:
    """The AI's tags less the ones you removed, plus yours (site/app.js tagsOf)."""
    mine = ((st or {}).get("tags") or {}).get(item["id"]) or {}
    hide = {t.lower() for t in mine.get("hide") or []}
    ai = [t for t in (item.get("ai") or {}).get("tags") or [] if t.lower() not in hide]
    have = {t.lower() for t in ai}
    return ai + [t for t in mine.get("add") or [] if t.lower() not in have]


def is_visible(item: dict, st: dict) -> bool:
    """In the library or one of your groups: not hidden or in the bin (site/app.js isHidden)."""
    if item["id"] in st.get("bin", ()):
        return False
    mine = st["keep"].get(item["id"])
    if mine is True or mine is False:
        return mine
    if item["id"] in st["not_saved"]:
        return False
    return (item.get("ai") or {}).get("useful") is not False


def media_list(item: dict) -> list[tuple[str, dict]]:
    """(name, media) with the names the site uses: "0", "1"… for the post, "q0"… for a quoted post."""
    out = [(str(i), m) for i, m in enumerate(item.get("media") or []) if m.get("key")]
    out += [(f"q{i}", m) for i, m in enumerate((item.get("quote") or {}).get("media") or []) if m.get("key")]
    return out


def display_of(item: dict, st: dict) -> str:
    if not media_list(item):
        return "text"
    return st["overrides"].get(item["id"]) or (item.get("ai") or {}).get("display") or "media"


def media_binned(item: dict, overrides: dict) -> bool:
    """Kept as text, so its pictures and videos are in the bin or deleted, and aren't searched. Not when the
    AI only read the caption, or wrote no notes, nor pictures you uploaded (site/app.js mediaBinned is the same)."""
    ai, media = item.get("ai") or {}, item.get("media") or []
    if not media or item.get("platform") == "up":
        return False
    if not any(m.get("key") for m in media):
        return True
    return (bool(ai.get("content")) and ai.get("step") != "caption"
            and (overrides.get(item["id"]) or ai.get("display")) == "content")


# ---------- words ----------

def _clip(text: str, n: int = MAX_PASSAGE) -> str:
    text = re.sub(r"[ \t]+", " ", str(text or "")).strip()
    return text[:n]


def caption_text(item: dict) -> str:
    if docs.is_doc(item):
        return ""  # its full text is indexed in passages of its own
    quote = item.get("quote") or {}
    article = item.get("article") or {}
    parts = [item.get("text"), quote.get("text"), article.get("title"), article.get("text"),
             (item.get("link") or {}).get("title")]
    return "\n\n".join(p for p in parts if p)


def notes_text(item: dict, st: dict | None = None) -> str:
    ai = item.get("ai") or {}
    author = item.get("author") or {}
    quote_author = ((item.get("quote") or {}).get("author") or {}).get("handle")
    parts = [ai.get("title"), ai.get("summary"), ai.get("content"), ai.get("place"), ai.get("category"),
             " ".join(tags_of(item, st)), " ".join(ai.get("links") or []),
             author.get("handle") and f"@{author['handle']}", author.get("name"), item.get("location"),
             quote_author and f"@{quote_author}"]
    doc = item.get("doc") or {}
    parts += [doc.get("title") if doc.get("title") != ai.get("title") else "", doc.get("path"), doc.get("type"),
              doc.get("about"), ", ".join(doc.get("inside") or [])]
    return "\n".join(p for p in parts if p)


def windows(segments: list, seconds: float = WINDOW_SECONDS) -> list[tuple[float | None, str]]:
    """Whisper's segments [[start, end, text], ...] joined into windows of about `seconds`.
    A start below zero means the words came without times."""
    out: list[tuple[float | None, str]] = []
    start, words = None, []
    for seg in segments:
        try:
            s, text = float(seg[0]), str(seg[2] or "").strip()
        except (TypeError, ValueError, IndexError):
            continue
        if not text:
            continue
        if s < 0:
            out.append((None, text))
            continue
        if start is None:
            start = s
        elif s - start >= seconds or sum(len(w) for w in words) > 900:
            out.append((round(start, 1), " ".join(words)))
            start, words = s, []
        words.append(text)
    if words:
        out.append((round(start or 0.0, 1), " ".join(words)))
    return out


def passages(item: dict, segments: dict | None, st: dict | None = None, text: str = "") -> list[list]:
    """[kind, media, start, text] rows for full-text search. `text` is a document's full text."""
    ai = item.get("ai") or {}
    rows: list[list] = []
    if caption_text(item):
        rows.append(["caption", "", None, _clip(caption_text(item))])
    if notes_text(item, st):
        rows.append(["notes", "", None, _clip(notes_text(item, st))])
    if ai.get("on_screen_text"):
        rows.append(["screen", "", None, _clip(ai["on_screen_text"])])
    said = (segments or {}).get("media") or {}
    timed = [(name, t, text) for name, segs in sorted(said.items()) for t, text in windows(segs)]
    if timed:
        rows += [["said", name, t, _clip(text)] for name, t, text in timed]
    elif ai.get("transcript"):
        rows.append(["said", "", None, _clip(ai["transcript"])])
    if text:
        rows += [["doc", "", None, _clip(p)] for p in docs.split(text, docs.PASSAGE)]
    return rows[:MAX_PASSAGES]


def about_text(item: dict, segments: dict | None, text: str = "") -> str:
    """What the post vector is made from, in EmbeddingGemma's document format: the AI's summary and
    labels first, then trimmed caption, notes, on-screen text and speech, so long transcripts
    don't drown out what the post is about."""
    ai = item.get("ai") or {}
    title = (ai.get("title") or "").strip() or "none"
    said = " ".join(text for segs in ((segments or {}).get("media") or {}).values()
                    for _, text in windows(segs)) or ai.get("transcript") or ""
    cut = lambda text, n: re.sub(r"\s+", " ", str(text or "")).strip()[:n]
    parts = [cut(ai.get("summary"), 600),
             ai.get("category") and f"Category: {ai['category']}",
             ai.get("place") and f"Place: {ai['place']}",
             ai.get("tags") and "Tags: " + ", ".join(ai["tags"][:12]),
             cut(caption_text(item), 1200),
             cut(ai.get("content"), 1500),
             ai.get("on_screen_text") and "On screen: " + cut(ai["on_screen_text"], 500),
             said and "Said: " + cut(said, 1500), cut(text, 3000)]
    title = title if title != "none" else (item.get("doc") or {}).get("title") or "none"
    text = "\n".join(p for p in parts if p)
    return f"title: {title} | text: {text or title}"


ABOUT_VERSION = 2


def card(item: dict, st: dict) -> dict:
    """A post or document in brief, kept in D1 for agents (lib/library.js): the site's functions can't
    read the whole library file on each call."""
    ai, doc = item.get("ai") or {}, item.get("doc") or {}
    author = item.get("author") or {}
    out = {
        "title": ai.get("title") or doc.get("title") or _clip(caption_text(item) or item.get("text"), 100).split("\n")[0],
        "url": item.get("url"), "author": f"@{author['handle']}" if author.get("handle") else author.get("name"),
        "summary": _clip(ai.get("summary"), 500) or _clip(item.get("text"), 300), "place": _clip(ai.get("place"), 120),
        "tags": tags_of(item, st)[:16], "created": item.get("created_at"),
        "media": [{k: m[k] for k in ("type", "key", "thumb", "poster", "duration") if m.get(k)}
                  for m in (item.get("media") or [])[:10] if m.get("key")],
        "text_only": media_binned(item, st["overrides"]),  # lib/search.js leaves out what's in its pictures and videos
        "doc": {k: doc[k] for k in ("type", "path", "words", "text", "by", "inside") if doc.get(k)},
    }
    return {"card": {k: v for k, v in out.items() if v}, "platform": item.get("platform"),
            "category": ai.get("category") or "", "saved_at": int(item.get("saved_at") or 0),
            "visible": is_visible(item, st)}


def rerank_text(item: dict, segments: dict | None, st: dict | None = None) -> str:
    """A short plain description of the post (under 1,200 characters, the reranker reads about 500
    tokens), kept in D1 so search can rerank its top results against the query."""
    ai = item.get("ai") or {}
    cut = lambda text, n: re.sub(r"\s+", " ", str(text or "")).strip()[:n]
    said = " ".join(text for segs in ((segments or {}).get("media") or {}).values()
                    for _, text in windows(segs)) or ai.get("transcript") or ""
    parts = [cut(ai.get("title"), 120), cut(ai.get("summary"), 400),
             ai.get("category") and f"Category: {ai['category']}.",
             ai.get("place") and f"Place: {cut(ai['place'], 80)}.",
             tags_of(item, st) and "Tags: " + ", ".join(tags_of(item, st)[:12]) + ".",
             ai.get("on_screen_text") and "On screen: " + cut(ai["on_screen_text"], 200),
             caption_text(item) and "Caption: " + cut(caption_text(item), 250),
             said and "Said: " + cut(said, 250)]
    return cut(" ".join(p for p in parts if p), 1200)


# ---------- frames ----------

def frame_count(duration: float) -> int:
    """About 8 for a typical reel: 2 or 3 for short clips, up to 16 for long videos."""
    if duration < 3:
        return 1
    return max(2, min(16, round(duration / 6.5)))


def scene_changes(video: Path, threshold: float = 0.3) -> list[float]:
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(video), "-an", "-vf",
                        f"select='gt(scene,{threshold})',showinfo", "-f", "null", "-"],
                       capture_output=True, text=True, timeout=600)
    return [float(t) for t in re.findall(r"pts_time:([0-9.]+)", r.stderr or "")]


def pick_times(duration: float, cuts: list[float], n: int) -> list[float]:
    """n moments spread over the video: in each of n equal stretches, just after the first scene
    change there, or the middle of the stretch when nothing changes."""
    if duration <= 0:
        return [0.0]
    if n <= 1:
        return [round(min(1.0, duration / 2), 1)]
    times = []
    width = duration / n
    for b in range(n):
        lo, hi = b * width, (b + 1) * width
        inside = [c for c in cuts if lo <= c < hi - 0.4]
        t = inside[0] + 0.3 if inside else lo + width / 2
        times.append(round(min(max(t, 0.2), duration - 0.1), 1))
    return sorted(set(times))


def grab(video: Path, t: float, dest: Path, side: int = FRAME_SIDE) -> Path | None:
    fit = f"scale='if(gt(iw,ih),min({side},iw),-2)':'if(gt(iw,ih),-2,min({side},ih))'"
    r = subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{t:.2f}", "-i", str(video), "-frames:v", "1",
                        "-vf", fit, "-q:v", "4", str(dest)], capture_output=True, timeout=120)
    return dest if r.returncode == 0 and dest.exists() and dest.stat().st_size > 500 else None


def tiny(path: Path) -> bytes:
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vf", "scale=16:16,format=gray",
                        "-f", "rawvideo", "pipe:1"], capture_output=True, timeout=60)
    return r.stdout if len(r.stdout) == 256 else b""


def same_picture(a: bytes, b: bytes, limit: float = 7.0) -> bool:
    if not a or not b:
        return False
    return sum(abs(x - y) for x, y in zip(a, b)) / 256 < limit


def video_frames(video: Path, workdir: Path, prefix: str) -> list[tuple[float, Path]]:
    """Frames worth searching: spread out, at scene changes, near-duplicates dropped."""
    duration = mediautil.probe(video).get("duration") or 0
    cuts = scene_changes(video) if duration >= 3 else []
    out: list[tuple[float, Path]] = []
    last = b""
    for t in pick_times(duration, cuts, frame_count(duration)):
        path = grab(video, t, workdir / f"{prefix}_{t:.1f}.jpg")
        if not path:
            continue
        look = tiny(path)
        if out and same_picture(look, last):
            continue  # nothing new on screen (a talking head, say)
        out.append((t, path))
        last = look
    return out


# ---------- vectors ----------

def decode(b64: str) -> list[float]:
    raw = base64.b64decode(b64)
    return list(struct.unpack(f"<{len(raw) // 4}f", raw))


def shorten(full: list[float], dims: int = INDEX_DIMS) -> list[float]:
    head = full[:dims]
    norm = math.sqrt(sum(v * v for v in head)) or 1.0
    return [round(v / norm, 6) for v in head]


def vector_id(item_id: str, tag: str) -> str:
    return f"{item_id}#{tag}"


# ---------- talking to the site ----------

class Site:
    """The site's /api/search-sync, with this run's R2 key."""

    def __init__(self, proof):
        self.proof = proof
        self.url = f"{config.SITE_URL}/api/search-sync"
        self.used_up = False

    def call(self, op: str, **body):
        delay = 5
        for attempt in range(5):
            try:
                r = requests.post(self.url, json={"op": op, **body}, timeout=180,
                                  headers={"x-docsource-key": self.proof()})
            except requests.RequestException as e:
                if attempt == 4:
                    raise RuntimeError(f"search-sync {op}: {e}") from None
                time.sleep(delay)
                delay *= 2
                continue
            try:
                data = r.json()
            except ValueError:
                data = {"error": r.text[:200]}
            if r.ok and data.get("success"):
                return data
            message = str(data.get("error") or data.get("errors") or r.status_code)[:300]
            if r.status_code == 429 and re.search(r"4006|neuron|allocation|daily", message, re.I):
                self.used_up = True
                raise UsedUp(message)
            if r.status_code in (429, 500, 502, 503, 504) and attempt < 4:
                time.sleep(delay)
                delay *= 2
                continue
            raise RuntimeError(f"search-sync {op} answered {r.status_code}: {message}")
        raise RuntimeError(f"search-sync {op} kept failing")

    def embed(self, inputs: list[dict]) -> list[str]:
        out: list[str] = []
        for i in range(0, len(inputs), EMBED_BATCH):
            out += self.call("embed", inputs=inputs[i:i + EMBED_BATCH])["data"]
        return out


class UsedUp(Exception):
    """Workers AI's free daily allowance is used up."""


# ---------- the index step ----------

def plan_vectors(item: dict, st: dict) -> list[tuple[str, str, str]]:
    """(tag, kind, source) for a library post: its meaning, then pictures and videos if it's shown
    as media. Frames are found later, from the video itself."""
    plan = [("p", "text", "")]
    if docs.is_doc(item) and st.get("doc_parts", True):
        # One part is what the "p" vector already covers
        n = item["doc"].get("parts") or 0
        plan += [(f"c{k}", "part", str(k)) for k in range(n if n > 1 else 0)]
    if display_of(item, st) == "media":
        for name, m in media_list(item):
            if m.get("type") == "video":
                plan.append((f"v{name}", "video", m["key"]))
            else:
                plan.append((f"i{name}", "image", m.get("thumb") or m["key"]))
    return plan


def index(store: Store, items: dict[str, dict], deadline: float, proof, transcribe=None,
          workers: int = 4, site: Site | None = None) -> dict:
    """Bring the search index up to date, library first, until `deadline`.
    `transcribe(video_path, workdir)` gives a video's segments (the site's Whisper), or None to skip."""
    site = site or Site(proof)
    st = site_state(store)
    state = store.get_json("search/state.json", None) or {}
    if state.get("version") != VERSION:
        state = {"version": VERSION, "posts": {}}
    known: dict = state["posts"]
    counts = {"words": 0, "vectors": 0, "embedded": 0, "removed": 0, "transcribed": 0, "failed": 0}
    started = time.time()
    ready = site.call("status")
    if not ready.get("db"):
        log("search: the site has no search database yet (D1 binding), skipped")
        return counts
    vectors_ready = bool(ready.get("vectors") and ready.get("ai"))
    room = DOC_VECTORS_LIMIT - sum(len(p.get("vids") or []) for p in known.values())
    if not vectors_ready:
        log("search: no vector index on the site yet, so words only for now")

    def save_state() -> None:
        state["updated_at"] = int(time.time())
        summary = {"posts": sum(1 for p in known.values() if p.get("w")),
                   "with_vectors": sum(1 for p in known.values() if p.get("vids")),
                   "vectors": sum(len(p.get("vids") or []) for p in known.values()),
                   "library": library_size, "not_fetched": not_fetched, "total": len(wanted), "updated_at": state["updated_at"]}
        state["counts"] = summary
        store.put_json("search/state.json", state)
        store.put_json("search/status.json", summary)  # small, for the site's status line

    # 1. Posts that are gone: their words and vectors go too
    wanted = {i: it for i, it in items.items() if it.get("status") == "ok" and i not in st["deleted"]}
    library_size = sum(1 for it in wanted.values() if is_visible(it, st))
    not_fetched = sum(1 for i, it in items.items() if it.get("status") != "ok" and i not in st["deleted"] and is_visible(it, st))
    gone = [i for i in known if i not in wanted]
    for start in range(0, len(gone), 100):
        batch = gone[start:start + 100]
        vids = [v for i in batch for v in known[i].get("vids") or []]
        site.call("forget", ids=batch, vectors=vids)
        for i in batch:
            known.pop(i, None)
            for key in (segments_key(i), vectors_key(i)):
                try:
                    store.delete(key)
                except Exception:
                    pass
        counts["removed"] += len(batch)
    if gone:
        log(f"search: forgot {len(gone)} deleted posts")
        save_state()

    # 2. What each post should have now
    seg_keys = set(store.list("search/segments/"))
    if not state.get("spoken"):  # once: the loops Whisper fell into before they were taken out (sorting.spoken)
        def tidy(key: str) -> bool:
            data = store.get_json(key, None) or {}
            media = {name: sorting.spoken_segments(segs) for name, segs in (data.get("media") or {}).items()}
            if media != (data.get("media") or {}):
                store.put_json(key, {**data, "media": media})
                return True
            return False

        with ThreadPoolExecutor(16) as pool:
            tidied = {key for key, changed in zip(seg_keys, pool.map(tidy, seg_keys)) if changed}
        for i, entry in known.items():
            if segments_key(i) in tidied:
                entry["w"] = ""  # indexed again
        state["spoken"] = True
        log(f"search: took what wasn't speech out of {len(tidied)} posts")

    def segments_of(i: str) -> dict | None:
        key = segments_key(i)
        return store.get_json(key, None) if key in seg_keys else None

    def doc_sig(it: dict) -> tuple:
        return (it["doc"]["sha"],) if docs.is_doc(it) else ()

    todo = []
    for i, it in wanted.items():
        visible = is_visible(it, st)
        if visible and docs.is_doc(it):
            # Parts while there's room in the index; a document that has them keeps them
            has = any("#c" in v for v in (known.get(i) or {}).get("vids") or [])
            n = it["doc"].get("parts") or 0
            st["doc_parts"] = has or room >= n
            room -= n if st["doc_parts"] and not has else 0
        plan = plan_vectors(it, st) if visible else []
        has_segs = segments_key(i) in seg_keys
        words_sig = _hash(VERSION, caption_text(it), notes_text(it, st), (it.get("ai") or {}).get("on_screen_text"),
                          (it.get("ai") or {}).get("transcript"), has_segs, *doc_sig(it))
        vec_sig = _hash(VERSION, FRAMES_VERSION, LAYOUT_VERSION, plan, words_sig if visible else "") if visible else ""
        entry = known.get(i) or {}
        if not vectors_ready:
            vec_sig = entry.get("v", "")  # vectors wait until the index exists
        about_sig = _hash(ABOUT_VERSION, words_sig, card(it, st))
        if entry.get("w") != words_sig or entry.get("v", "") != vec_sig or entry.get("a") != about_sig:
            todo.append((it.get("saved_at") or 0, i, visible, plan, words_sig, vec_sig))
    # Library posts first, newest first, so search is useful early on a first run
    todo.sort(key=lambda t: (not t[2], -t[0]))
    log(f"search: {len(todo)} posts to index ({sum(1 for t in todo if t[2])} in the library)")

    words_queue: list[tuple[str, str, dict]] = []                       # (id, words sig, payload)
    about_queue: list[tuple[str, str, str]] = []                        # (id, about sig, text)
    vector_queue: list[tuple[str, str, list, list, list]] = []         # (id, sig, vids, upsert, delete)

    def flush(force: bool = False) -> None:
        if words_queue and (force or len(words_queue) >= WORDS_BATCH):
            site.call("words", posts=[payload for _, _, payload in words_queue])
            for i, sig, _ in words_queue:
                known.setdefault(i, {})["w"] = sig
            counts["words"] += len(words_queue)
            words_queue.clear()
        if about_queue and (force or len(about_queue) >= ABOUT_BATCH):
            site.call("about", posts=[{"id": i, "about": text, **card(wanted[i], st)} for i, _, text in about_queue])
            for i, sig, _ in about_queue:
                known.setdefault(i, {})["a"] = sig
            counts["about"] = counts.get("about", 0) + len(about_queue)
            about_queue.clear()
        size = sum(len(q[3]) for q in vector_queue)
        if vector_queue and (force or size >= VECTOR_BATCH):
            upsert = [v for q in vector_queue for v in q[3]]
            delete = [v for q in vector_queue for v in q[4]]
            for k in range(0, max(len(upsert), 1), VECTOR_BATCH):
                site.call("vectors", upsert=upsert[k:k + VECTOR_BATCH], delete=delete if k == 0 else [])
            for i, sig, vids, _, _ in vector_queue:
                known.setdefault(i, {}).update(v=sig, vids=vids)
            counts["vectors"] += len(upsert)
            vector_queue.clear()

    transcribe_left = [MAX_TRANSCRIBE_PER_RUN]

    def work(job) -> dict:
        _, i, visible, plan, words_sig, vec_sig = job
        it = wanted[i]
        entry = known.get(i) or {}
        out: dict = {"id": i, "w": words_sig}
        workdir = Path(tempfile.mkdtemp(prefix="ds-search-"))
        try:
            segs = segments_of(i)
            words = (store.get_bytes(it["doc"]["text"]) or b"").decode("utf-8", "ignore") if docs.is_doc(it) else ""
            # What's said, for library videos nobody has transcribed yet
            if visible and not media_binned(it, st["overrides"]) and segs is None and transcribe and not site.used_up and transcribe_left[0] > 0 and any(
                    m.get("type") == "video" for _, m in media_list(it)):
                transcribe_left[0] -= 1
                said: dict = {}
                try:
                    for name, m in media_list(it):
                        if m.get("type") != "video":
                            continue
                        local = workdir / f"{name}.mp4"
                        local.write_bytes(store.get_bytes(m["key"]) or b"")
                        said[name] = transcribe(local, workdir)
                    segs = {"id": i, "model": config.CF_SPEECH_MODEL.split("/")[-1], "media": said,
                            "at": int(time.time())}
                    store.put_json(segments_key(i), segs)
                    seg_keys.add(segments_key(i))
                    out["transcribed"] = True
                    out["w"] = words_sig = _hash(VERSION, caption_text(it), notes_text(it, st),
                                                 (it.get("ai") or {}).get("on_screen_text"),
                                                 (it.get("ai") or {}).get("transcript"), True)
                    vec_sig = _hash(VERSION, FRAMES_VERSION, LAYOUT_VERSION, plan, words_sig)
                except Exception as e:
                    if "allowance" in str(e).lower() or isinstance(e, UsedUp):
                        site.used_up = True
                    segs = None
            if entry.get("w") != out["w"]:
                out["words"] = {"id": i, "platform": it.get("platform"), "passages": passages(it, segs, st, words)}
            about_sig = _hash(ABOUT_VERSION, out["w"], card(it, st))
            if entry.get("a") != about_sig:
                out["about"] = (about_sig, rerank_text(it, segs, st))
            if not vectors_ready:
                return out
            if not visible:
                if entry.get("v") or entry.get("vids"):
                    out.update(v="", vids=[], delete=entry.get("vids") or [])
                return out
            if entry.get("v") == vec_sig or site.used_up:
                return out
            # Vectors: reuse full-size copies whose source hasn't changed, embed the rest
            saved = store.get_json(vectors_key(i), None) or {}
            have = saved.get("v") or {}
            fresh: dict[str, dict] = {}
            pieces: list[str] | None = None
            needed: list[tuple[str, str, dict]] = []  # (vector tag, source hash, embedding input)
            for tag, kind, source in plan:
                if kind == "part":
                    pieces = pieces if pieces is not None else docs.parts(words)
                    if int(source) >= len(pieces):
                        continue
                    text = f"title: {it['doc']['title']} | text: {pieces[int(source)]}"
                    h = _hash(text)
                    if have.get(tag, {}).get("h") == h:
                        fresh[tag] = have[tag]
                    else:
                        needed.append((tag, h, {"text": text}))
                elif kind == "text":
                    text = about_text(it, segs, words)
                    h = _hash(text)
                    if have.get(tag, {}).get("h") == h:
                        fresh[tag] = have[tag]
                    else:
                        needed.append((tag, h, {"text": text}))
                elif kind == "image":
                    h = _hash(source, FRAME_SIDE)
                    if have.get(tag, {}).get("h") == h:
                        fresh[tag] = have[tag]
                        continue
                    raw = store.get_bytes(source)
                    if not raw:
                        continue
                    src = workdir / f"{tag}.src"
                    src.write_bytes(raw)
                    small = mediautil.small_image(src, workdir / f"{tag}.jpg", FRAME_SIDE)
                    if small:
                        needed.append((tag, h, {"image": base64.b64encode(small.read_bytes()).decode()}))
                else:  # a video: frames, found once and kept in R2 next to the video
                    name = tag[1:]
                    reuse = {k: v for k, v in have.items() if k.startswith(f"f{name}@") and v.get("src") == source
                             and v.get("fv") == FRAMES_VERSION}
                    if reuse:
                        fresh.update(reuse)
                        continue
                    local = workdir / f"{name}.mp4"
                    local.write_bytes(store.get_bytes(source) or b"")
                    platform, post = i.split(":", 1)
                    for t, path in video_frames(local, workdir, f"f{name}"):
                        ftag = f"f{name}@{t:g}"
                        store.put_file(f"media/{platform}/{post}/frames/{name}_{t:g}.jpg", path, "image/jpeg")
                        needed.append((ftag, _hash(source, t), {"image": base64.b64encode(path.read_bytes()).decode(),
                                                               "src": source}))
            if needed:
                vecs = site.embed([{k: v for k, v in inp.items() if k in ("text", "image")} for _, _, inp in needed])
                for (tag, h, inp), b64 in zip(needed, vecs):
                    fresh[tag] = {"h": h, "b": b64, **({"src": inp["src"], "fv": FRAMES_VERSION} if "src" in inp else {})}
                out["embedded"] = len(needed)
                store.put_json(vectors_key(i), {"id": i, "model": "embeddinggemma-2", "dims": FULL_DIMS, "v": fresh})
            vids = [vector_id(i, tag) for tag in fresh]
            out["upsert"] = [{"id": vector_id(i, tag), "values": shorten(decode(v["b"])),
                              "namespace": namespace_of(tag)} for tag, v in fresh.items()]
            out["delete"] = [v for v in entry.get("vids") or [] if v not in vids]
            out.update(v=vec_sig, vids=vids)
            return out
        finally:
            shutil.rmtree(workdir, ignore_errors=True)

    last_save = time.time()
    with ThreadPoolExecutor(workers) as pool:
        jobs = iter(todo)
        running: dict = {}

        def submit() -> None:
            if time.time() < deadline:
                job = next(jobs, None)
                if job is not None:
                    running[pool.submit(work, job)] = job

        for _ in range(workers * 2):
            submit()
        while running:
            finished, _ = wait(list(running), return_when=FIRST_COMPLETED)
            for fut in finished:
                job = running.pop(fut)
                try:
                    out = fut.result()
                except UsedUp:
                    site.used_up = True
                    out = None
                except Exception as e:
                    counts["failed"] += 1
                    log(f"search: {job[1]} failed: {str(e)[:200]}")
                    out = None
                if out:
                    i = out["id"]
                    if "words" in out:
                        words_queue.append((i, out["w"], out["words"]))
                    else:
                        known.setdefault(i, {})["w"] = out["w"]
                    if "about" in out:
                        about_queue.append((i, *out["about"]))
                    if "v" in out:
                        vector_queue.append((i, out["v"], out["vids"], out.get("upsert") or [], out.get("delete") or []))
                    counts["embedded"] += out.get("embedded", 0)
                    counts["transcribed"] += 1 if out.get("transcribed") else 0
                submit()
            try:
                flush()
            except UsedUp:
                site.used_up = True
            if time.time() - last_save > 60:
                save_state()
                last_save = time.time()
    flush(force=True)

    # 3. How strongly each one is connected to the others
    def meaning(i: str) -> list[list[float]]:
        have = (store.get_json(vectors_key(i), None) or {}).get("v") or {}
        tags = (["p"] if "p" in have else []) + [t for t in have if t.startswith("c")]
        return [shorten(decode(have[t]["b"])) for t in tags] if tags[:1] == ["p"] else []

    if vectors_ready:
        try:
            counts.update(weights.update(store, site, known, meaning))
        except Exception as e:  # connections can wait for the next run
            log(f"search: couldn't weigh connections: {str(e)[:200]}")
    save_state()
    if site.used_up:
        log("search: Workers AI's free allowance is used up for today; vectors continue next run")
    counts["seconds"] = int(time.time() - started)
    counts["left"] = sum(1 for t in todo if (known.get(t[1]) or {}).get("w") != t[4]
                         or (known.get(t[1]) or {}).get("v", "") != t[5])
    log(f"search: {counts}")
    return counts


# ---------- tuning ----------

def evaluate(store: Store, queries: list[str], proof) -> dict:
    """For tuning: how each query ranks the library's posts by meaning and by looks, with the full
    768 numbers and with the first 512, 256 and 128, and with and without the query prefix.
    Written to media/_eval/latest.json (private: the site serves it only when you're signed in),
    so nothing about the library shows in the Actions log."""
    site = Site(proof)
    files = [k for k in store.list("search/vectors/") if k.endswith(".json")]
    with ThreadPoolExecutor(16) as pool:
        saved = [d for d in pool.map(lambda k: store.get_json(k, None), files) if d]
    vectors = [(d["id"], tag, decode(v["b"])) for d in saved for tag, v in (d.get("v") or {}).items()]
    asks = [f"task: search result | query: {q}" for q in queries] + list(queries)
    full = [decode(b) for b in site.embed([{"text": t} for t in asks])]
    report = {"queries": {}, "vectors": len(vectors)}
    cut = {dims: [shorten(v, dims) for _, _, v in vectors] for dims in (768, 512, 256, 128)}
    for n, q in enumerate(queries):
        report["queries"][q] = {}
        for label, qv in (("prefix", full[n]), ("plain", full[len(queries) + n])):
            for dims in (768, 512, 256, 128):
                qs = shorten(qv, dims)
                scored = [(sum(a * b for a, b in zip(qs, cv)), i, tag) for cv, (i, tag, _) in zip(cut[dims], vectors)]
                about = sorted((s for s in scored if s[2] == "p"), reverse=True)[:15]
                looks, seen = [], set()
                for s in sorted((s for s in scored if s[2] != "p"), reverse=True):
                    if s[1] not in seen:
                        seen.add(s[1])
                        looks.append(s)
                    if len(looks) == 15:
                        break
                report["queries"][q][f"{label}-{dims}"] = {
                    "about": [[round(s, 4), i] for s, i, _ in about],
                    "looks": [[round(s, 4), i, tag] for s, i, tag in looks],
                }
    store.put_json("media/_eval/latest.json", report)
    log(f"search eval: {len(queries)} queries against {len(vectors)} vectors, saved for the site")
    return report
