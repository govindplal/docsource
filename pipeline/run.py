"""One sync run: read new links from the inbox, fetch posts, store media, ask Gemini, update the index."""
from __future__ import annotations

import shutil
import tempfile
import time
import traceback
from pathlib import Path

from . import analyze, config, instagram, media as mediautil, x
from .errors import FetchError
from .links import Link, extract
from .store import Store, open_store

REFERER = {"x": "https://x.com/", "ig": "https://www.instagram.com/"}


def log(msg: str) -> None:
    print(msg, flush=True)


def _store_media(store: Store, item: dict, workdir: Path) -> list[tuple[Path, str]]:
    """Download every image/video of the post (and of a quoted post), upload to the store."""
    platform, post_id = item["id"].split(":", 1)
    groups = [("", item.get("media") or [])]
    if item.get("quote"):
        groups.append(("q", item["quote"].get("media") or []))

    for_ai: list[tuple[Path, str]] = []
    for prefix, group in groups:
        for i, m in enumerate(group):
            name = f"{prefix}{i}"
            base = f"media/{platform}/{post_id}/{name}"
            raw = mediautil.download(m.pop("src"), workdir / f"{name}.bin", REFERER[platform])
            poster_src = m.pop("poster_src", None)
            if m["type"] == "video":
                video = mediautil.shrink_video(raw, workdir / f"{name}.mp4", config.MAX_VIDEO_SIDE)
                m.update({k: v for k, v in mediautil.probe(video).items() if v is not None})
                store.put_file(f"{base}.mp4", video, "video/mp4")
                m["key"] = f"{base}.mp4"
                poster = mediautil.poster(video, workdir / f"{name}.poster.jpg")
                if not poster and poster_src:
                    try:
                        poster = mediautil.download(poster_src, workdir / f"{name}.poster.jpg",
                                                    REFERER[platform])
                    except mediautil.MediaError:
                        poster = None
                if poster:
                    store.put_file(f"{base}.poster.jpg", poster, "image/jpeg")
                    m["poster"] = f"{base}.poster.jpg"
                    thumb = mediautil.thumb(poster, workdir / f"{name}.thumb.jpg")
                    if thumb:
                        store.put_file(f"{base}.thumb.jpg", thumb, "image/jpeg")
                        m["thumb"] = f"{base}.thumb.jpg"
                for_ai.append((video, "video"))
            else:
                ext = mediautil.extension_for(raw, ".jpg")
                image = raw.rename(workdir / f"{name}{ext}")
                info = mediautil.probe(image)
                m["width"] = info.get("width") or m.get("width")
                m["height"] = info.get("height") or m.get("height")
                store.put_file(f"{base}{ext}", image)
                m["key"] = f"{base}{ext}"
                thumb = mediautil.thumb(image, workdir / f"{name}.thumb.jpg")
                if thumb:
                    store.put_file(f"{base}.thumb.jpg", thumb, "image/jpeg")
                    m["thumb"] = f"{base}.thumb.jpg"
                for_ai.append((image, "image"))
    return for_ai


def _run_ai(item: dict, files: list[tuple[Path, str]], workdir: Path) -> None:
    if not files:
        item["ai"], item["needs_ai"] = None, False
        return
    if not analyze.enabled():
        item["needs_ai"] = True
        return
    try:
        item["ai"] = analyze.analyze(item, files, workdir)
        item["needs_ai"] = False
        item.pop("ai_error", None)
    except analyze.RateLimited:
        item["needs_ai"] = True
        raise
    except Exception as e:  # keep the post even if Gemini fails on it
        item["needs_ai"] = True
        item["ai_error"] = str(e)[:300]


def process_link(store: Store, link: Link, workdir: Path) -> dict:
    item = x.fetch(link.post_id) if link.platform == "x" else instagram.fetch(link.post_id)
    item["id"] = link.key
    item["saved_at"] = link.saved_at
    item["status"] = "ok"
    item["fetched_at"] = int(time.time())
    try:
        files = _store_media(store, item, workdir)
    except mediautil.MediaError as e:
        raise FetchError(f"media download failed: {e}") from None
    item["ai"] = None
    try:
        _run_ai(item, files, workdir)
    except analyze.RateLimited:
        pass  # caught up in a later run
    return item


def _reanalyze(store: Store, item: dict, workdir: Path) -> None:
    files: list[tuple[Path, str]] = []
    for group in [item.get("media") or [], (item.get("quote") or {}).get("media") or []]:
        for m in group:
            data = store.get_bytes(m["key"]) if m.get("key") else None
            if data is None:
                continue
            path = workdir / Path(m["key"]).name
            path.write_bytes(data)
            files.append((path, "video" if m["type"] == "video" else "image"))
    _run_ai(item, files, workdir)


def sync() -> dict:
    store = open_store()
    index = store.get_json("data/index.json", {"items": []})
    items: dict[str, dict] = {it["id"]: it for it in index.get("items", [])}
    queue = [Link.from_dict(d) for d in store.get_json("data/queue.json", [])]
    state = store.get_json("data/state.json", {"failures": {}})
    failures: dict = state.setdefault("failures", {})
    started = time.time()

    def save():
        ordered = sorted(items.values(), key=lambda it: it.get("saved_at") or 0, reverse=True)
        store.put_json("data/index.json", {"generated_at": int(time.time()), "items": ordered})
        store.put_json("data/queue.json", [l.to_dict() for l in queue])

    # 1. New files in the inbox
    queued = {l.key for l in queue}
    added = 0
    for key in store.list("inbox/"):
        if key.startswith("inbox/done/"):
            continue
        found = extract(key, store.get_bytes(key) or b"")
        fresh = [
            l for l in found
            if l.key not in queued and (l.key not in items or items[l.key].get("status") != "ok")
        ]
        queue.extend(fresh)
        queued.update(l.key for l in fresh)
        added += len(fresh)
        store.move(key, "inbox/done/" + key[len("inbox/"):])
        log(f"inbox: {key} → {len(found)} links, {len(fresh)} new")
    save()

    # 2. Fetch queued posts
    done = failed = 0
    ig_blocked = False
    for link in list(queue):
        if done + failed >= config.MAX_ITEMS_PER_RUN:
            break
        if link.platform == "ig" and ig_blocked:
            continue
        workdir = Path(tempfile.mkdtemp(prefix="ds-"))
        try:
            item = process_link(store, link, workdir)
            items[link.key] = item
            queue.remove(link)
            failures.pop(link.key, None)
            done += 1
            ai = item.get("ai") or {}
            log(f"ok   {link.key}  {len(item.get('media') or [])} media  "
                f"{ai.get('display', 'text' if not item.get('media') else 'pending AI')}")
        except Exception as e:
            failed += 1
            permanent = isinstance(e, FetchError) and e.permanent
            f = failures.setdefault(link.key, {"count": 0})
            f.update(count=f["count"] + 1, error=str(e)[:300], last_try=int(time.time()))
            log(f"fail {link.key}  attempt {f['count']}: {str(e)[:160]}")
            if not isinstance(e, FetchError):
                traceback.print_exc()
            if permanent or f["count"] >= config.MAX_ATTEMPTS:
                items[link.key] = {
                    "id": link.key, "platform": link.platform, "url": link.url,
                    "saved_at": link.saved_at, "status": "unavailable", "error": str(e)[:300],
                    "media": [], "text": "",
                }
                queue.remove(link)
            low = str(e).lower()
            if link.platform == "ig" and not permanent and ("rate-limit" in low or "login" in low):
                ig_blocked = True
                log("Instagram is refusing anonymous requests from this machine; "
                    "remaining Instagram posts wait for the next run")
        finally:
            shutil.rmtree(workdir, ignore_errors=True)
        if link.platform == "ig":
            time.sleep(config.IG_DELAY)
        if (done + failed) % 10 == 0:
            save()
    save()

    # 3. Catch up on Gemini for posts fetched while it was unavailable or rate limited
    analysed = 0
    if analyze.enabled():
        for item in list(items.values()):
            if analysed >= config.MAX_ANALYSES_PER_RUN or not item.get("needs_ai"):
                continue
            workdir = Path(tempfile.mkdtemp(prefix="ds-ai-"))
            try:
                _reanalyze(store, item, workdir)
                analysed += 1
                log(f"ai   {item['id']}  {(item.get('ai') or {}).get('display', 'failed')}")
            except analyze.RateLimited:
                log("Gemini rate limit reached; the rest are analysed next run")
                break
            finally:
                shutil.rmtree(workdir, ignore_errors=True)
            if analysed % 10 == 0:
                save()
        save()

    summary = {
        "finished_at": int(time.time()),
        "seconds": int(time.time() - started),
        "new_links": added,
        "fetched": done,
        "failed": failed,
        "analysed": analysed,
        "queue": len(queue),
        "waiting_for_ai": sum(1 for it in items.values() if it.get("needs_ai")),
        "total": len(items),
        "instagram_blocked": ig_blocked,
    }
    state["last_run"] = summary
    store.put_json("data/state.json", state)
    log(f"done: {summary}")
    return summary
