"""Documents in the library, next to posts: Notion pages, Google Drive files, uploads and notes.

They arrive as records in docs-inbox/ (written by the site: uploads, the Drive script, agents) or
straight from pipeline/notion.py. A document becomes an item like a post's, with a "doc" part, and
its full text goes to media/<platform>/<id>/doc.md (so deleting it removes everything it had):

  id        nt:<page>  gd:<file>  up:<hash>  nb:<id>  wb:<hash>   (Notion, Drive, uploaded, note, web page)
  text      the first lines, for its tile
  doc       {title, type, path, words, sha, text: key of the full text, parts, file: key of an uploaded original}
  ai        category, summary and tags. Documents are never hidden as "just for fun"
"""
from __future__ import annotations

import hashlib
import re
import time

from . import extract
from .store import Store

PLATFORMS = ("nt", "gd", "up", "nb", "wb")
INBOX = "docs-inbox/"
ID = re.compile(r"^(nt|gd|up|nb|wb):[\w-]{1,80}$")
PASSAGE = 1200     # characters per passage for word search
PART = 1800        # characters per part for meaning search (one vector each)
MAX_PARTS = 40     # vectors per document at most: long ones are sampled evenly


def log(msg: str) -> None:
    print(msg, flush=True)


def is_doc(item: dict) -> bool:
    return bool(item.get("doc"))


def text_key(item_id: str) -> str:
    platform, name = item_id.split(":", 1)
    return f"media/{platform}/{name}/doc.md"


def split(text: str, size: int) -> list[str]:
    """Pieces of about `size` characters, cut between paragraphs, lines or sentences."""
    out, current = [], ""
    for block in re.split(r"\n\s*\n", text):
        block = block.strip()
        while len(block) > size:
            cut = max(block.rfind("\n", size // 2, size), block.rfind(". ", size // 2, size) + 1)
            cut = cut if cut > 0 else block.rfind(" ", size // 2, size)
            cut = cut if cut > 0 else size
            if current:
                out.append(current)
                current = ""
            out.append(block[:cut].strip())
            block = block[cut:].strip()
        if not block:
            continue
        if current and len(current) + len(block) + 2 > size:
            out.append(current)
            current = block
        else:
            current = f"{current}\n\n{block}" if current else block
    if current:
        out.append(current)
    return [p for p in out if p]


def parts(text: str) -> list[str]:
    """The pieces that get a vector: all of them, or MAX_PARTS spread over a long document."""
    pieces = split(text, PART)
    if len(pieces) <= MAX_PARTS:
        return pieces
    return [pieces[i * len(pieces) // MAX_PARTS] for i in range(MAX_PARTS)]


def excerpt(text: str, title: str = "", n: int = 500) -> str:
    lines = [re.sub(r"^[#>\-*\s]+|\*\*|<[^>]{1,200}>", "", l).strip() for l in text[:6000].split("\n")]
    lines = [re.sub(r"\s*(?<!\\)\|\s*", ", ", l.strip("| ")) if l.startswith("|") else l for l in lines if not re.match(r"^\|[\s|:-]*$", l)]
    lines = [re.sub(r"(?<![\w*])\*([^*\s][^*]*)\*(?!\w)", r"\1", l) for l in lines if l and l.lower() != title.lower()]
    out = " ".join(lines)
    return out if len(out) <= n else out[:n].rsplit(" ", 1)[0] + "…"


def put(store: Store, items: dict[str, dict], record: dict, text: str, kind: str = "") -> dict:
    """Add a document to the library or bring it up to date."""
    item_id = record["id"]
    now = int(time.time())
    old = items.get(item_id) or {}
    text = extract.tidy(text)
    title = " ".join(str(record.get("title") or "").split())[:200] or excerpt(text, n=80) or "Untitled"
    sha = hashlib.sha1(text.encode()).hexdigest()[:16]
    changed = (old.get("doc") or {}).get("sha") != sha
    if changed:
        store.put_bytes(text_key(item_id), text.encode(), "text/markdown; charset=utf-8")
    words = len(text.split())
    before = (old.get("doc") or {}).get("words") or 0
    ai = old.get("ai")
    item = {
        "id": item_id, "platform": item_id.split(":", 1)[0], "url": record.get("url") or "",
        "author": {"handle": "", "name": str(record.get("author") or "")[:80]},
        "created_at": record.get("created_at") or old.get("created_at"),
        "saved_at": record.get("modified_at") or now, "fetched_at": old.get("fetched_at") or now,
        "status": "ok", "text": excerpt(text, title), "media": [],
        "doc": {"title": title, "type": record.get("type") or extract.LABEL.get(kind, "Document"),
                "path": str(record.get("path") or "")[:200], "words": words, "sha": sha, "text": text_key(item_id),
                "parts": len(parts(text)), **({"file": record["file"]} if record.get("file") else {}),
                **({"by": str(record["by"])[:60]} if record.get("by") else {})},
        "ai": {**ai, "title": title} if ai else None,
        # Sorted again only when it's new or has changed a lot, not for every small edit
        "needs_ai": bool(not ai or old.get("needs_ai") or (changed and abs(words - before) > 0.3 * max(before, 60))),
    }
    if record.get("tags"):
        item["doc"]["tags"] = [str(t).lower()[:40] for t in record["tags"]][:12]
    items[item_id] = item
    return item


def clean_ai(item: dict, ai: dict) -> dict:
    """The AI's answer for a document: it keeps its own title and is never hidden."""
    ai = dict(ai)
    ai["title"] = item["doc"]["title"]
    ai["useful"] = True
    if ai.get("category") == "Just for fun":
        ai["category"] = "Other useful"
    own = item["doc"].get("tags") or []
    ai["tags"] = own + [t for t in ai.get("tags") or [] if t not in own]
    return ai


def put_picture(store: Store, items: dict[str, dict], record: dict, data: bytes) -> dict:
    """An uploaded picture or screenshot: an item with one image, sorted like a post's."""
    import shutil
    import tempfile
    from pathlib import Path

    from . import media as mediautil

    item_id, now = record["id"], int(time.time())
    platform, name = item_id.split(":", 1)
    work = Path(tempfile.mkdtemp(prefix="ds-up-"))
    try:
        src = work / "0.bin"
        src.write_bytes(data)
        src = src.rename(work / f"0{mediautil.extension_for(src, '.jpg')}")
        info = mediautil.probe(src)
        if not info.get("width"):
            raise extract.Unreadable("the picture couldn't be opened")
        media = {"type": "image", "width": info["width"], "height": info.get("height"),
                 "key": f"media/{platform}/{name}/{src.name}"}
        store.put_file(media["key"], src)
        thumb = mediautil.thumb(src, work / "0.thumb.jpg")
        if thumb:
            media["thumb"] = f"media/{platform}/{name}/0.thumb.jpg"
            store.put_file(media["thumb"], thumb, "image/jpeg")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    items[item_id] = {
        "id": item_id, "platform": platform, "url": "", "author": {"handle": "", "name": ""}, "created_at": now,
        "saved_at": now, "fetched_at": now, "status": "ok", "text": str(record.get("title") or "")[:200],
        "media": [media], "ai": None, "needs_ai": True}
    return items[item_id]


def take_inbox(store: Store, items: dict[str, dict], gone: set[str]) -> tuple[dict, list[str]]:
    """Read what the site left in docs-inbox/. Returns counts, and the keys to delete once the
    library is saved (so a run that stops halfway loses nothing). Several versions of one document
    come in order, oldest first: their names end in the time they were sent."""
    counts = {"added": 0, "updated": 0, "failed": 0}
    keys = sorted(k for k in store.list(INBOX) if k.endswith(".json"))
    finished: list[str] = []
    from . import web

    problems = store.get_json("data/docs_failed.json", None) or {}
    for key in keys:
        record = store.get_json(key, None) or {}
        item_id = str(record.get("id") or "")
        file_key = record.get("file") or ""
        name = str(record.get("name") or record.get("title") or "")
        temporary = file_key.startswith("docs-files/")
        if not ID.match(item_id) or item_id in gone or (file_key and not file_key.startswith(("docs-files/", "media/up/"))):
            finished += [key] + ([file_key] if temporary else [])
            continue
        known = item_id in items
        try:
            if item_id.startswith("wb:"):
                if not str(record.get("url") or "").startswith(("https://", "http://")):
                    raise extract.Unreadable("it has no web address")
                web.take(store, items, record, store.get_bytes(file_key) if file_key else None)
            elif file_key:
                data = store.get_bytes(file_key)
                if data is None:
                    raise extract.Unreadable("the file didn't arrive")
                if str(record.get("mime") or "").startswith("image/"):
                    put_picture(store, items, record, data)
                    temporary = True  # kept again under its own name
                else:
                    kind, text = extract.extract(data, name, str(record.get("mime") or ""))
                    put(store, items, {**record, "file": None if temporary else file_key}, text, kind)
            else:
                put(store, items, record, str(record.get("text") or ""))
            counts["updated" if known else "added"] += 1
            problems.pop(item_id, None)
        except extract.Unreadable as e:
            counts["failed"] += 1
            problems[item_id] = {"title": name[:120], "why": str(e), "at": int(time.time())}
        finished += [key] + ([file_key] if file_key and temporary else [])
        if item_id.startswith("gd:"):
            source = store.get_json("data/sources/gd.json", None) or {"docs": {}}
            source["docs"][item_id[3:]] = record.get("version") or ""
            source["updated_at"] = int(time.time())
            store.put_json("data/sources/gd.json", source)
    if keys:
        store.put_json("data/docs_failed.json", dict(list(problems.items())[-100:]))
        log(f"docs: {counts}")
    return counts, finished
