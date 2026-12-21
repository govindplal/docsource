"""Public Instagram posts, read logged out through yt-dlp's Instagram client.

yt-dlp only returns videos, so this keeps the raw post data it fetches and reads
images, carousels and captions from that.
"""
from __future__ import annotations

import re

import threading
import time

from yt_dlp import YoutubeDL
from yt_dlp.extractor.instagram import InstagramIE
from yt_dlp.utils import ExtractorError

from . import config
from .errors import FetchError


class _RawInstagram(InstagramIE):
    """Keeps the raw post data yt-dlp fetched, per thread."""

    def _extract_product(self, product_info, *args, **kwargs):
        _local.raw = product_info
        return super()._extract_product(product_info, *args, **kwargs)


_local = threading.local()
_gate = threading.Lock()
_last_request = [0.0]


def _client() -> _RawInstagram:
    if getattr(_local, "client", None) is None:
        ydl = YoutubeDL({"quiet": True, "no_warnings": True, "socket_timeout": 30})
        _local.client = _RawInstagram(ydl)
    return _local.client


def _wait_turn() -> None:
    """One Instagram request at a time across all workers, IG_DELAY seconds apart."""
    with _gate:
        wait = _last_request[0] + config.IG_DELAY - time.time()
        if wait > 0:
            time.sleep(wait)
        _last_request[0] = time.time()


def _best_image(node: dict) -> str | None:
    candidates = (node.get("image_versions2") or {}).get("candidates") or []
    if candidates:
        return max(candidates, key=lambda c: (c.get("width") or 0) * (c.get("height") or 0))["url"] \
            if any(c.get("width") for c in candidates) else candidates[0]["url"]
    return node.get("display_uri") or node.get("display_url")


def _best_video(node: dict) -> str | None:
    versions = node.get("video_versions") or []
    if not versions:
        return node.get("video_url")
    sized = [v for v in versions if v.get("width")]
    if sized:
        return max(sized, key=lambda v: v["width"] * (v.get("height") or 1))["url"]
    return versions[0]["url"]


def _media_of(node: dict) -> dict | None:
    if node.get("media_type") == 2 or node.get("video_versions"):
        src = _best_video(node)
        return {
            "type": "video", "src": src, "poster_src": _best_image(node),
            "width": node.get("original_width"), "height": node.get("original_height"),
            "duration": node.get("video_duration"),
        } if src else None
    src = _best_image(node)
    return {
        "type": "image", "src": src,
        "width": node.get("original_width"), "height": node.get("original_height"),
        "alt": node.get("accessibility_caption"),
    } if src else None


def fetch(code: str) -> dict:
    url = f"https://www.instagram.com/p/{code}/"
    _local.raw = None
    _wait_turn()
    try:
        _client().extract(url)
    except ExtractorError as e:
        if _local.raw is None:
            msg = re.sub(r"^\[[^\]]*\]\s*[\w-]+:\s*", "", str(e).replace("\n", " "))
            msg = re.sub(r"\s*(If it is not, then|Use --cookies|See\s+https).*$", "", msg)
            if "empty media response" in msg:
                msg = "Instagram returned nothing for this post (deleted, private, or refusing for now)"
            low = msg.lower()
            permanent = any(s in low for s in (
                "only available for registered users who follow", "not available",
                "restricted", "page not found", "deleted",
            )) and "rate-limit" not in low and "refusing for now" not in low
            raise FetchError(msg[:300], permanent=permanent) from None
    raw = _local.raw
    if not raw:
        raise FetchError("Instagram returned no post data")

    nodes = raw.get("carousel_media") or [raw]
    media = [m for m in (_media_of(n) for n in nodes) if m]
    user = raw.get("user") or {}
    caption = raw.get("caption") or {}
    return {
        "id": f"ig:{code}",
        "platform": "ig",
        "url": f"https://www.instagram.com/{'reel' if raw.get('product_type') == 'clips' else 'p'}/{code}/",
        "author": {
            "handle": user.get("username"),
            "name": user.get("full_name"),
            "avatar": user.get("profile_pic_url"),
        },
        "created_at": raw.get("taken_at"),
        "text": caption.get("text") if isinstance(caption, dict) else "",
        "location": (raw.get("location") or {}).get("name"),
        "media": media,
    }
