"""X posts, read through the public FxTwitter API (no login, no X API key)."""
from __future__ import annotations

import time

import requests

from . import config
from .errors import FetchError
from .media import UA

API = "https://api.fxtwitter.com/status/{id}"


def _get(post_id: str) -> dict:
    last = None
    for attempt in range(3):
        try:
            r = requests.get(API.format(id=post_id), headers={"User-Agent": UA}, timeout=30)
        except requests.RequestException as e:
            last = FetchError(f"network error: {e}")
            time.sleep(3 * (attempt + 1))
            continue
        if r.status_code == 200:
            try:
                return r.json()
            except ValueError:
                raise FetchError("not an X post id", permanent=True) from None
        if r.status_code in (401, 403, 404):
            raise FetchError(
                {404: "post deleted or account suspended", 401: "post is private",
                 403: "post is private"}[r.status_code],
                permanent=True,
            )
        last = FetchError(f"FxTwitter returned HTTP {r.status_code}")
        time.sleep(5 * (attempt + 1))
    raise last or FetchError("could not reach FxTwitter")


def _pick_video(video: dict) -> str | None:
    mp4s = [
        f for f in (video.get("formats") or video.get("variants") or [])
        if (f.get("container") == "mp4" or ".mp4" in (f.get("url") or "")) and f.get("url")
    ]

    def side(f):
        # Variant urls carry the size: .../vid/avc1/1280x720/....mp4
        for part in f["url"].split("/"):
            if "x" in part and part.replace("x", "").isdigit():
                w, h = part.split("x")
                return max(int(w), int(h))
        return 0

    fitting = [f for f in mp4s if 0 < side(f) <= config.MAX_VIDEO_SIDE]
    pool = fitting or mp4s
    if not pool:
        return video.get("url")
    return max(pool, key=lambda f: (f.get("bitrate") or 0, side(f)))["url"]


def _media(tweet: dict) -> list[dict]:
    out = []
    for m in (tweet.get("media") or {}).get("all") or []:
        kind = m.get("type")
        if kind == "photo":
            url = m.get("url", "")
            if "pbs.twimg.com/media/" in url and "name=" not in url:
                url += ("&" if "?" in url else "?") + "name=orig"
            out.append({"type": "image", "src": url, "width": m.get("width"), "height": m.get("height")})
        elif kind in ("video", "gif"):
            out.append({
                "type": "video", "gif": kind == "gif", "src": _pick_video(m),
                "poster_src": m.get("thumbnail_url"), "width": m.get("width"),
                "height": m.get("height"), "duration": m.get("duration"),
            })
    return [m for m in out if m.get("src")]


def _clean_text(tweet: dict) -> str:
    """Swap t.co links for real ones and drop the trailing pic.x.com links of attached media."""
    raw = tweet.get("raw_text") or {}
    text = raw.get("text") or tweet.get("text") or ""
    for facet in raw.get("facets") or []:
        original = facet.get("original")
        if not original or not original.startswith("http"):
            continue
        if facet.get("type") == "media":
            text = text.replace(original, "")
        elif facet.get("type") == "url":
            text = text.replace(original, facet.get("replacement") or facet.get("display") or original)
    return text.strip()


def _author(a: dict) -> dict:
    return {"handle": a.get("screen_name"), "name": a.get("name"), "avatar": a.get("avatar_url")}


def _article(tweet: dict) -> dict | None:
    art = tweet.get("article")
    if not isinstance(art, dict):
        return None
    blocks = (art.get("content") or {}).get("blocks") or []
    body = "\n\n".join(b.get("text", "") for b in blocks if b.get("text"))
    return {"title": art.get("title"), "text": body or art.get("preview_text")}


def fetch(post_id: str) -> dict:
    tweet = _get(post_id).get("tweet")
    if not tweet:
        raise FetchError("FxTwitter returned no post", permanent=True)
    quote = tweet.get("quote")
    card = tweet.get("twitter_card")
    external = tweet.get("external") or {}
    return {
        "id": f"x:{tweet['id']}",
        "platform": "x",
        "url": tweet.get("url") or f"https://x.com/i/status/{post_id}",
        "author": _author(tweet.get("author") or {}),
        "created_at": tweet.get("created_timestamp"),
        "text": _clean_text(tweet),
        "lang": tweet.get("lang"),
        "article": _article(tweet),
        "quote": {
            "url": quote.get("url"),
            "author": _author(quote.get("author") or {}),
            "text": _clean_text(quote),
            "created_at": quote.get("created_timestamp"),
            "media": _media(quote),
        } if isinstance(quote, dict) else None,
        "link": {"url": external.get("url"), "title": external.get("title")}
        if external.get("url") else None,
        "card": card if isinstance(card, str) else None,
        "media": _media(tweet),
    }
