"""One sync run: read new links from the inbox, fetch posts, store media, ask the AI, update the index."""
from __future__ import annotations

import shutil
import tempfile
import time
import traceback
from collections import deque
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path

from . import analyze, config, docs, instagram, media as mediautil, notion, web, x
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


def _keep_segments(store: Store | None, item: dict) -> None:
    """Whisper's timed segments ride along in the AI result; they're filed for search, not kept in the post."""
    segments = (item.get("ai") or {}).pop("_segments", None)
    if store is not None and segments:
        from . import search

        store.put_json(search.segments_key(item["id"]), {
            "id": item["id"], "model": config.CF_SPEECH_MODEL.split("/")[-1], "media": segments, "at": int(time.time())})


def _sort_doc(item: dict, store: Store | None) -> None:
    """A document's category, summary and tags, from its first few thousand characters."""
    if not analyze.enabled() or analyze.paused():
        return  # still waiting: the next run asks
    if item["platform"] == "wb" and store is not None:
        try:
            web.sort(store, item, lambda prompt, schema: analyze._ask_vision([{"type": "text", "text": prompt}], schema))
            item["needs_ai"] = False
            item.pop("ai_error", None)
        except analyze.RateLimited:
            pass
        except Exception as e:
            item["ai_error"] = type(e).__name__
        return
    raw = store.get_bytes(item["doc"]["text"]) if store is not None else None
    item["_words"] = (raw or b"")[:40000].decode("utf-8", "ignore")[:6000]
    try:
        item["ai"] = docs.clean_ai(item, analyze.categorise_text(item))
        item["needs_ai"] = False
        item.pop("ai_error", None)
    except analyze.RateLimited:
        pass
    except Exception as e:
        item["ai_error"] = str(e)[:300]
    finally:
        item.pop("_words", None)


_modal = [False]  # Modal looks and listens (cloud/brain.py), so the sync only reads captions and flags what needs more (needs_ai)
MODAL_WAIT = 2 * 86400  # how long a post waits for that before the sync does it itself


def _left_for_modal(item: dict) -> bool:
    return _modal[0] and time.time() - (item.get("fetched_at") or 0) < MODAL_WAIT


def _run_ai(item: dict, files: list[tuple[Path, str]], workdir: Path, store: Store | None = None) -> None:
    if docs.is_doc(item):
        _sort_doc(item, store)
        return
    if not files:
        # Text-only posts show as they are; the AI only gives them a category, when it can
        item["ai"], item["needs_ai"] = None, False
        if analyze.enabled() and not analyze.paused():
            try:
                item["ai"] = analyze.categorise_text(item)
            except Exception:
                pass  # the Modal job or a later run can categorise it
        return
    if not analyze.enabled() or analyze.paused():
        item["needs_ai"] = True
        return
    try:
        if _left_for_modal(item):
            item["ai"] = analyze.analyze(item, files, workdir, only_read=True)
            item["needs_ai"] = item["ai"].pop("look")
            if item["needs_ai"]:
                item["ai"]["display"] = "media"  # until it's been looked at
            return
        item["ai"] = analyze.analyze(item, files, workdir)
        item["needs_ai"] = False
        item.pop("ai_error", None)
        try:
            _keep_segments(store, item)
        except Exception:
            (item.get("ai") or {}).pop("_segments", None)
    except analyze.RateLimited:
        item["needs_ai"] = True  # analysed in the catch-up pass or a later run
    except Exception as e:  # keep the post even if the AI fails on it
        item["needs_ai"] = not item.get("ai")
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
    _run_ai(item, files, workdir, store)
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
    _run_ai(item, files, workdir, store)


def _fetch_one(store: Store, link: Link) -> dict:
    workdir = Path(tempfile.mkdtemp(prefix="ds-"))
    try:
        return process_link(store, link, workdir)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def _analyse_one(store: Store, item: dict) -> dict:
    workdir = Path(tempfile.mkdtemp(prefix="ds-ai-"))
    try:
        _reanalyze(store, item, workdir)
        return item
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def browser_key(item_id: str) -> str:
    return "ai/" + item_id.replace(":", "_", 1) + ".json"


def merge_browser_results(store: Store, items: dict[str, dict]) -> tuple[list[str], int]:
    """Apply results from the "Sort on this computer" page. Returns the keys read (to file away
    once the index is saved) and how many posts they sorted."""
    keys, applied = [], 0
    for key in store.list("ai/"):
        if not key.endswith(".json"):
            continue
        keys.append(key)
        data = store.get_json(key, None) or {}
        it = items.get(data.get("id"))
        add = data.get("add")
        if it and isinstance(add, dict):
            # Extra fields (a category, say) for a post that keeps its own choices: fill gaps only
            current = it.get("ai") or {}
            for field, value in add.items():
                if current.get(field) in (None, "", []):
                    current[field] = value
            it["ai"] = current
            applied += 1
            continue
        ai = data.get("ai")
        if not it or not isinstance(ai, dict) or ai.get("display") not in ("media", "content"):
            continue
        current = it.get("ai") or {}
        if current and not it.get("needs_ai") and not data.get("again"):
            continue  # the sync got there first
        it["ai"], it["needs_ai"] = ai, False
        it.pop("ai_error", None)
        applied += 1
    return keys, applied


def purge_deleted(store: Store, items: dict[str, dict], queue: list) -> set[str]:
    """Posts deleted on the site: remove their media and AI notes from R2 and drop them from the
    library and the queue. The list of deleted ids stays, so they're never added again."""
    gone = set((store.get_json("data/deleted.json", None) or {}).get("ids") or [])
    doomed = [item_id for item_id in items if item_id in gone]
    if doomed:
        from concurrent.futures import ThreadPoolExecutor

        def remove(item_id: str) -> None:
            platform, post = item_id.split(":", 1)
            keys = store.list(f"media/{platform}/{post}/") + [f"ai-done/{platform}_{post}.json",
                                                               f"search/segments/{platform}_{post}.json",
                                                               f"search/vectors/{platform}_{post}.json"]
            for key in keys:
                try:
                    store.delete(key)
                except Exception:
                    pass

        with ThreadPoolExecutor(16) as pool:
            list(pool.map(remove, doomed))
        for item_id in doomed:
            items.pop(item_id, None)
        log(f"deleted {len(doomed)} posts and their media, as asked on the site")
    queue[:] = [l for l in queue if l.key not in gone]
    return gone


def purge_media(store: Store, items: dict[str, dict]) -> int:
    """Posts kept as text whose pictures and videos were deleted from the bin: the files go, the post
    and its text stay. What it had (a video, three pictures) stays noted, without the files."""
    asked = (store.get_json("data/deleted.json", None) or {}).get("media") or []
    todo = [items[i] for i in asked if i in items and not i.startswith("up:")
            and any(m.get("key") for m in items[i].get("media") or [])]

    def remove(item: dict) -> None:
        folder = "media/" + item["id"].replace(":", "/", 1) + "/"
        for key in store.list(folder):
            if not key.split("/")[-1].startswith("q"):  # a quoted post's pictures (q0.jpg) are still shown
                store.delete(key)
        item["media"] = [{k: v for k, v in m.items() if k not in ("key", "thumb", "poster")} for m in item["media"]]

    done = 0
    with ThreadPoolExecutor(16) as pool:
        for job in [pool.submit(remove, item) for item in todo]:
            try:
                job.result()
                done += 1
            except Exception as e:  # it keeps its files' names, so the next run tries again
                log(f"couldn't delete a post's media: {type(e).__name__}")
    if done:
        log(f"deleted the media of {done} posts kept as text, as asked on the site")
    return done


MANY_TEXTS = 10  # more than this in one run get one line together


def say_kept_as_text(store: Store, items: dict[str, dict], site) -> int:
    """Tell What was done which posts the AI newly kept as text, their pictures and videos now in the
    bin. Each post is told once."""
    from .search import media_binned

    yours = store.get_json("data/overrides.json", {}) or {}
    new = [it for i, it in items.items() if it.get("status") == "ok" and not it.get("told_text") and i not in yours
           and media_binned(it, {}) and any(m.get("key") for m in it["media"])]
    if not new:
        return 0
    if len(new) > MANY_TEXTS:
        events = [{"title": f"{len(new)} posts", "texts": len(new), "did": "kept as text, with their pictures and videos in the bin"}]
    else:
        def had(it: dict) -> str:
            videos = [m for m in it["media"] if m.get("type") == "video"]
            word = "picture" if not videos else "video" if len(videos) == len(it["media"]) else "picture and video"
            return word if len(it["media"]) == 1 else "pictures and videos" if " " in word else word + "s"
        events = [{"post": it["id"], "title": it["ai"].get("title") or "", "did": f"kept as text, with its {had(it)} in the bin"} for it in new]
    site.call("texts", events=events)
    for it in new:
        it["told_text"] = True
    return len(new)


def update_not_saved(store: Store, items: dict[str, dict]) -> int:
    """Posts that aren't on the extension's latest full saved list (liked, never saved, or unsaved
    since) are listed in data/not_saved.json, and the site hides them. Nothing is deleted.
    A list much shorter than the library is treated as incomplete and ignored."""
    hidden: list[str] = []
    # Instagram only for now: X's bookmark list loads less reliably, and X likes aren't collected
    for platform in ("ig",):
        saved = store.get_json(f"data/saved_list_{platform}.json", None)
        if not saved or not saved.get("ids"):
            continue
        ids, at = set(saved["ids"]), saved.get("at") or 0
        prefix = platform + ":"
        library = [it for it in items.values() if it["id"].startswith(prefix) and it.get("status") == "ok"]
        if len(ids) < 0.7 * len(library):
            log(f"{platform} saved list has {len(ids)} posts against {len(library)} in the library: looks incomplete, ignored")
            continue
        missing = [it["id"] for it in library
                   if it["id"][len(prefix):] not in ids and (it.get("saved_at") or 0) < at]
        hidden += missing
        log(f"{platform}: {len(missing)} posts in the library aren't in the saved list; hidden")
    previous = (store.get_json("data/not_saved.json", None) or {}).get("ids")
    if previous != hidden:
        store.put_json("data/not_saved.json", {"ids": hidden, "checked_at": int(time.time())})
    return len(hidden)


def sync() -> dict:
    store = open_store()
    _modal[0] = bool((store.get_json("config/modal.json", None) or {}).get("watches"))
    index = store.get_json("data/index.json", {"items": []})
    items: dict[str, dict] = {it["id"]: it for it in index.get("items", [])}
    queue = [Link.from_dict(d) for d in store.get_json("data/queue.json", [])]
    state = store.get_json("data/state.json", {"failures": {}})
    failures: dict = state.setdefault("failures", {})
    started = time.time()
    deadline = started + config.RUN_MINUTES * 60
    counts = {"done": 0, "failed": 0, "analysed": 0, "added": 0, "from_browser": 0}
    taken: list[str] = []

    def save(running: bool = True):
        merged, applied = merge_browser_results(store, items)
        counts["from_browser"] += applied
        if applied:
            log(f"merged {applied} results from the sort page")
        ordered = sorted(items.values(), key=lambda it: it.get("saved_at") or 0, reverse=True)
        store.put_json("data/index.json", {"generated_at": int(time.time()), "items": ordered})
        for key in merged:
            store.move(key, "ai-done/" + key[len("ai/"):])
        while taken:  # documents read from their inbox, now that they're in the saved library
            store.delete(taken.pop())
        store.put_json("data/queue.json", [l.to_dict() for l in queue])
        state["running"] = {
            "since": int(started), "fetched": counts["done"], "failed": counts["failed"],
            "analysed": counts["analysed"], "queue": len(queue), "updated_at": int(time.time()),
        } if running else None
        store.put_json("data/state.json", state)

    # 0. Posts deleted on the site go for good
    gone = purge_deleted(store, items, queue)
    purge_media(store, items)

    # 1. New files in the inbox (read again during the run, so links sent mid-run aren't left waiting)
    queued = {l.key for l in queue}

    def read_inbox() -> list[Link]:
        added: list[Link] = []
        for key in store.list("inbox/"):
            if key.startswith("inbox/done/"):
                continue
            found = extract(key, store.get_bytes(key) or b"")
            fresh = [
                l for l in found
                if l.key not in queued and l.key not in gone
                and (l.key not in items or items[l.key].get("status") != "ok")
            ]
            queue.extend(fresh)
            queued.update(l.key for l in fresh)
            added.extend(fresh)
            counts["added"] += len(fresh)
            store.move(key, "inbox/done/" + key[len("inbox/"):])
            log(f"inbox: {key} → {len(found)} links, {len(fresh)} new")
        return added

    read_inbox()
    update_not_saved(store, items)
    doc_counts, notion_counts = None, None
    try:
        doc_counts, finished_docs = docs.take_inbox(store, items, gone)
        taken += finished_docs
    except Exception as e:
        log(f"docs: skipped this run ({type(e).__name__}: {str(e)[:200]})")
    save()
    notion_token = config.NOTION_TOKEN or (store.get_json("config/notion.json", None) or {}).get("token")
    if notion_token:
        try:
            notion_counts = notion.pull(store, items, gone, notion_token,
                                        min(deadline, time.time() + config.NOTION_MINUTES * 60))
        except Exception as e:
            log(f"notion: skipped this run ({type(e).__name__}: {str(e)[:200]})")
        save()

    # 2. Fetch queued posts, several at a time
    ig_blocked = False
    todo = deque(queue)
    inflight: dict = {}
    last_save = time.time()

    def finish(link: Link, item: dict | None, error: Exception | None) -> None:
        nonlocal ig_blocked
        if item is not None:
            items[link.key] = item
            queue.remove(link)
            failures.pop(link.key, None)
            counts["done"] += 1
            ai = item.get("ai") or {}
            log(f"ok   {link.key}  {len(item.get('media') or [])} media  "
                f"{ai.get('display', 'text' if not item.get('media') else 'waiting for AI')}")
            return
        counts["failed"] += 1
        permanent = isinstance(error, FetchError) and error.permanent
        f = failures.setdefault(link.key, {"count": 0})
        f.update(count=f["count"] + 1, error=str(error)[:300], last_try=int(time.time()))
        log(f"fail {link.key}  attempt {f['count']}: {str(error)[:160]}")
        if not isinstance(error, FetchError):
            traceback.print_exception(error)
        if permanent or f["count"] >= config.MAX_ATTEMPTS:
            items[link.key] = {
                "id": link.key, "platform": link.platform, "url": link.url,
                "saved_at": link.saved_at, "status": "unavailable", "error": str(error)[:300],
                "media": [], "text": "",
            }
            queue.remove(link)
        low = str(error).lower()
        if link.platform == "ig" and not permanent and ("rate-limit" in low or "login" in low):
            if not ig_blocked:
                log("Instagram is refusing anonymous requests from this machine; "
                    "remaining Instagram posts wait for the next run")
            ig_blocked = True

    with ThreadPoolExecutor(max_workers=config.WORKERS) as pool:
        def submit_next() -> None:
            if time.time() > deadline or counts["done"] + counts["failed"] + len(inflight) >= config.MAX_ITEMS_PER_RUN:
                return
            while todo:
                link = todo.popleft()
                if link.platform == "ig" and ig_blocked:
                    continue
                inflight[pool.submit(_fetch_one, store, link)] = link
                return

        for _ in range(config.WORKERS * 2):
            submit_next()
        while inflight:
            finished, _ = wait(list(inflight), return_when=FIRST_COMPLETED)
            for fut in finished:
                link = inflight.pop(fut)
                try:
                    finish(link, fut.result(), None)
                except Exception as e:
                    finish(link, None, e)
                submit_next()
            if time.time() - last_save > 45:
                fresh = read_inbox()
                todo.extend(fresh)
                save()
                last_save = time.time()
                while fresh and len(inflight) < config.WORKERS * 2 and todo:
                    before = len(inflight)
                    submit_next()
                    if len(inflight) == before:
                        break
    save()

    # 3. Catch up on the AI for posts fetched while it was paused, failing or out of allowance, less what waits for Modal.
    #    Oldest first: the sort page works from the newest end, so the two rarely meet.
    if analyze.enabled() and not analyze.exhausted() and time.time() < deadline:
        waiting = sorted((it for it in items.values() if it.get("needs_ai") and not (it.get("ai") and _left_for_modal(it))),
                         key=lambda it: (it.get("platform") != "wb", it.get("saved_at") or 0))[: config.MAX_ANALYSES_PER_RUN]
        if waiting:
            log(f"catching up on AI for {len(waiting)} posts ({analyze.backend()})")
        with ThreadPoolExecutor(max_workers=config.WORKERS) as pool:
            pending = iter(waiting)
            inflight = {}

            def submit_ai() -> None:
                if time.time() > deadline or analyze.exhausted():
                    return
                for it in pending:
                    if not it.get("needs_ai"):
                        continue  # sorted meanwhile (merged from the Modal job or the sort page)
                    if store.get_bytes(browser_key(it["id"])) is not None:
                        continue  # a result is waiting, merged at the next save
                    if analyze.paused():
                        if analyze.exhausted():
                            return
                        # wait out the pause rather than skipping everything
                        time.sleep(max(0.0, analyze._paused_until[0] - time.time()))
                    inflight[pool.submit(_analyse_one, store, it)] = it
                    return

            for _ in range(config.WORKERS):
                submit_ai()
            rate_limited_in_row = 0
            while inflight:
                finished, _ = wait(list(inflight), return_when=FIRST_COMPLETED)
                for fut in finished:
                    it = inflight.pop(fut)
                    try:
                        fut.result()
                    except Exception as e:
                        it["ai_error"] = str(e)[:300]
                    if it.get("needs_ai") and not it.get("ai"):
                        rate_limited_in_row += 1
                    else:
                        rate_limited_in_row = 0
                        counts["analysed"] += 1
                        log(f"ai   {it['id']}  {(it.get('ai') or {}).get('display')}")
                    # Many refusals in a row: a daily limit, so leave the rest for tomorrow
                    if analyze.exhausted() and rate_limited_in_row == 1:
                        log("the AI's daily allowance is used up; the rest wait for tomorrow or the sort page")
                    if rate_limited_in_row < 20:
                        submit_ai()
                if time.time() - last_save > 45:
                    save()
                    last_save = time.time()

    # For What was done: the posts kept as text
    try:
        from . import search

        say_kept_as_text(store, items, search.Site(analyze._site_proof))
    except Exception as e:
        log(f"what was done: not told this run ({type(e).__name__}: {str(e)[:200]})")

    if config.CODE_OF:
        try:
            from .code import commits

            store.put_json("data/code.json", {"commits": commits(config.CODE_OF, config.env("GH_TOKEN"))})
        except Exception as e:
            log(f"your repositories: not read this run ({type(e).__name__})")

    # 4. The search index: words for every post, meaning and pictures for the library
    search_counts = None
    if config.SEARCH and time.time() < deadline:
        try:
            from . import search

            def transcribe(video: Path, workdir: Path) -> list:
                return analyze._transcribe(video, workdir, 0)[2]

            can_listen = analyze.enabled() and not analyze.exhausted() and not _modal[0]
            search_counts = search.index(store, items, min(deadline, time.time() + config.SEARCH_MINUTES * 60),
                                         analyze._site_proof, transcribe=transcribe if can_listen else None)
        except Exception as e:
            log(f"search: skipped this run ({type(e).__name__}: {str(e)[:200]})")

    summary = {
        "finished_at": int(time.time()),
        "seconds": int(time.time() - started),
        "new_links": counts["added"],
        "fetched": counts["done"],
        "failed": counts["failed"],
        "analysed": counts["analysed"],
        "sorted_in_browser": counts["from_browser"],
        "queue": len(queue),
        "waiting_for_ai": sum(1 for it in items.values() if it.get("needs_ai")),
        "total": len(items),
        "instagram_blocked": ig_blocked,
        "search": search_counts,
        "docs": doc_counts,
        "notion": notion_counts,
    }
    state["last_run"] = summary
    save(running=False)
    analyze.finish()
    log(f"done: {summary}")
    return summary
