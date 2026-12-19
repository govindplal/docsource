"""Find X and Instagram post links in whatever you give it.

Accepts: the Instagram data export (zip or saved_posts.json), the files the console
scripts in tools/ download, exports from bookmark extensions (json/jsonl/csv), or
plain text with links pasted one per line.
"""
from __future__ import annotations

import io
import json
import re
import time
import zipfile
from dataclasses import asdict, dataclass

IG_RE = re.compile(
    r"https?://(?:www\.|m\.)?instagram\.com/(?:[A-Za-z0-9_.]+/)?(?:p|reel|reels|tv)/(?!audio/)([A-Za-z0-9_-]{5,})"
)
X_RE = re.compile(
    r"https?://(?:(?:www|mobile)\.)?(?:x|twitter|fxtwitter|vxtwitter|fixupx|fixvx)\.com/"
    r"(?:[A-Za-z0-9_]{1,15}|i/web|i)/status(?:es)?/(\d{1,25})"
)
TS_KEYS = ("timestamp", "saved_at", "savedAt", "bookmarked_at", "created_at")


@dataclass
class Link:
    platform: str  # "x" or "ig"
    post_id: str
    saved_at: int | None = None

    @property
    def key(self) -> str:
        return f"{self.platform}:{self.post_id}"

    @property
    def url(self) -> str:
        if self.platform == "x":
            return f"https://x.com/i/status/{self.post_id}"
        return f"https://www.instagram.com/p/{self.post_id}/"

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict) -> "Link":
        return cls(d["platform"], d["post_id"], d.get("saved_at"))


def _links_in_text(text: str) -> list[Link]:
    found: list[tuple[int, Link]] = []
    for m in IG_RE.finditer(text):
        found.append((m.start(), Link("ig", m.group(1))))
    for m in X_RE.finditer(text):
        found.append((m.start(), Link("x", m.group(1))))
    return [link for _, link in sorted(found, key=lambda t: t[0])]


def _as_epoch(value) -> int | None:
    if isinstance(value, (int, float)) and value > 0:
        return int(value / 1000) if value > 10**12 else int(value)
    return None


def _links_in_json(obj) -> list[Link]:
    out: list[Link] = []

    def walk(node, inherited_ts=None):
        if isinstance(node, dict):
            ts = next((_as_epoch(node.get(k)) for k in TS_KEYS if _as_epoch(node.get(k))), None)
            ts = ts or inherited_ts
            for value in node.values():
                if isinstance(value, str):
                    for link in _links_in_text(value):
                        link.saved_at = link.saved_at or ts
                        out.append(link)
                else:
                    walk(value, ts)
        elif isinstance(node, list):
            for value in node:
                walk(value, inherited_ts)
        elif isinstance(node, str):
            out.extend(_links_in_text(node))

    walk(obj)
    return out


def _links_in_member(name: str, data: bytes) -> list[Link]:
    text = data.decode("utf-8", errors="replace")
    lower = name.lower()
    if lower.endswith(".json"):
        try:
            return _links_in_json(json.loads(text))
        except json.JSONDecodeError:
            pass
    if lower.endswith(".jsonl"):
        links: list[Link] = []
        for line in text.splitlines():
            try:
                links.extend(_links_in_json(json.loads(line)))
            except json.JSONDecodeError:
                links.extend(_links_in_text(line))
        return links
    return _links_in_text(text)


def extract(name: str, data: bytes) -> list[Link]:
    """All post links in one uploaded file, newest first as given, without duplicates."""
    links: list[Link] = []
    if zipfile.is_zipfile(io.BytesIO(data)):
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            members = [m for m in zf.namelist() if not m.endswith("/")]
            # A full Instagram export also lists liked and commented posts: keep only saved ones
            saved = [m for m in members if "saved" in m.lower()]
            for member in saved or members:
                if member.lower().endswith((".json", ".jsonl", ".txt", ".csv", ".html", ".htm")):
                    links.extend(_links_in_member(member, zf.read(member)))
    else:
        links = _links_in_member(name, data)

    seen: dict[str, Link] = {}
    for link in links:
        if link.key not in seen:
            seen[link.key] = link
        elif link.saved_at and not seen[link.key].saved_at:
            seen[link.key].saved_at = link.saved_at
    ordered = list(seen.values())

    # Keep the list's order (newest first) for posts with no saved date
    now = int(time.time())
    for i, link in enumerate(ordered):
        if link.saved_at is None:
            link.saved_at = now - i
    return ordered
