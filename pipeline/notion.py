"""Notion pages, for a sync with NOTION_TOKEN set.

A personal access token sees every page you can open in its workspace; an internal connection's token
sees only the pages you've shared with it. Every run lists them all (100 a
request) and reads those that are new or edited since last time, so a page you share later comes in
however old it is. What's been read is in data/sources/nt.json. Nothing is written to Notion.
"""
from __future__ import annotations

import re
import time
from datetime import datetime

import requests

from . import docs

API = "https://api.notion.com/v1"
VERSION = "2026-03-11"
MAX_EXTRA = 20  # parts of one very long page fetched separately


class NotionError(Exception):
    pass


def log(msg: str) -> None:
    print(msg, flush=True)


class Client:
    def __init__(self, token: str, pause: float = 0.35):  # Notion allows about 3 requests a second
        self.s = requests.Session()
        self.s.headers.update({"Authorization": f"Bearer {token}", "Notion-Version": VERSION})
        self.pause = pause

    def call(self, method: str, path: str, **kw) -> dict:
        for attempt in range(5):
            time.sleep(self.pause)
            try:
                r = self.s.request(method, API + path, timeout=60, **kw)
            except requests.RequestException as e:
                if attempt == 4:
                    raise NotionError(f"couldn't reach Notion ({type(e).__name__})") from None
                time.sleep(2 ** attempt)
                continue
            if r.status_code in (429, 500, 502, 503, 504, 529) and attempt < 4:
                try:
                    wait = float(r.headers.get("Retry-After") or 2 ** attempt)
                except ValueError:
                    wait = 2 ** attempt
                time.sleep(min(60, wait))
                continue
            if r.ok:
                return r.json()
            try:
                code = r.json().get("code") or ""
            except ValueError:
                code = ""
            raise NotionError(f"{r.status_code} {code}".strip())
        raise NotionError("Notion kept refusing")

    def pages(self):
        body = {"filter": {"property": "object", "value": "page"}, "page_size": 100,
                "sort": {"timestamp": "last_edited_time", "direction": "descending"}}
        while True:
            res = self.call("POST", "/search", json=body)
            yield from (p for p in res.get("results") or [] if p.get("object") == "page")
            if not res.get("has_more") or not res.get("next_cursor"):
                return
            body["start_cursor"] = res["next_cursor"]

    def markdown(self, page_id: str) -> str:
        params = {"markdown_version": "v2"}
        res = self.call("GET", f"/pages/{page_id}/markdown", params=params)
        text = res.get("markdown") or ""
        if res.get("truncated"):
            for block in (res.get("unknown_block_ids") or [])[:MAX_EXTRA]:
                try:
                    text += "\n\n" + (self.call("GET", f"/pages/{block}/markdown", params=params).get("markdown") or "")
                except NotionError:
                    continue  # a part it may not read
        return text


def _plain(rich: list | None) -> str:
    return "".join(t.get("plain_text") or "" for t in rich or [])


def title_of(page: dict) -> str:
    for prop in (page.get("properties") or {}).values():
        if prop.get("type") == "title":
            return _plain(prop.get("title")).strip()
    return ""


def properties(page: dict) -> str:
    """A database row's fields, as "Name: value" lines."""
    lines = []
    for name, p in (page.get("properties") or {}).items():
        kind = p.get("type")
        v = p.get(kind) if kind else None
        if kind == "title" or v in (None, "", [], {}):
            continue
        if kind == "rich_text":
            out = _plain(v)
        elif kind in ("select", "status"):
            out = v.get("name")
        elif kind == "multi_select":
            out = ", ".join(o.get("name") or "" for o in v)
        elif kind == "date":
            out = " to ".join(x for x in (v.get("start"), v.get("end")) if x)
        elif kind == "people":
            out = ", ".join(o.get("name") or "" for o in v if o.get("name"))
        elif kind == "checkbox":
            out = "yes" if v else ""
        elif kind in ("number", "url", "email", "phone_number"):
            out = str(v)
        elif kind == "formula":
            out = str(v.get(v.get("type")) or "") if v.get("type") in ("string", "number") else ""
        else:
            continue
        if out:
            lines.append(f"{name}: {out}")
    return "\n".join(lines)


def tidy(markdown: str) -> str:
    """Notion's Markdown without the tags that say how things look."""
    text = re.sub(r"<unknown\b[^>]*/?>", "", markdown)
    text = re.sub(r"<br\s*/?>", "\n", text)
    text = re.sub(r"<(page|database|mention-page|mention-database|mention-user|mention-date)\b[^>]*>([^<]*)</\1>", r"\2", text)
    text = re.sub(r"</?(callout|columns|column|details|summary|table|colgroup|col|tr|span|synced_block|table_of_contents|empty-block)\b[^>]*>", "", text)
    text = re.sub(r"<td\b[^>]*>(.*?)</td>\s*", r"\1 | ", text, flags=re.S)
    text = re.sub(r"\s*\{(?:color|toggle|align)=[^}]*\}", "", text)
    return text.strip()


def stamp(iso: str | None) -> int | None:
    try:
        return int(datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp())
    except ValueError:
        return None


def pull(store, items: dict[str, dict], gone: set[str], token: str, deadline: float, client: Client | None = None) -> dict:
    client = client or Client(token)
    state = store.get_json("data/sources/nt.json", None) or {}
    read: dict = state.get("docs") or {}
    nothing = set(state.get("nothing") or [])  # read, but empty or not readable, so not in the library
    counts = {"shared": 0, "added": 0, "updated": 0, "empty": 0, "failed": 0, "left": 0}
    error = ""
    try:
        listed = {p["id"].replace("-", ""): p for p in client.pages() if not p.get("in_trash")}
        counts["shared"] = len(listed)
        todo = [(i, p) for i, p in listed.items()
                # (a page read by a run that stopped before saving the library isn't in it: read again)
                if f"nt:{i}" not in gone and (read.get(i) != p.get("last_edited_time")
                                              or (f"nt:{i}" not in items and i not in nothing))]
        for n, (i, p) in enumerate(todo):
            if time.time() > deadline:
                counts["left"] = len(todo) - n
                break
            try:
                body = tidy(client.markdown(p["id"]))
            except NotionError as e:
                counts["failed"] += 1
                if str(e).startswith("401"):
                    raise
                if re.match(r"400|403|404|406", str(e)):
                    read[i] = p.get("last_edited_time")  # tried again when it's edited
                    nothing.add(i)
                continue
            text = "\n\n".join(x for x in (properties(p), body) if x)
            read[i] = p.get("last_edited_time")
            if not text:
                counts["empty"] += 1
                nothing.add(i)
                continue
            nothing.discard(i)
            known = f"nt:{i}" in items
            parent = p.get("parent") or {}
            above = listed.get(str(parent.get("page_id") or "").replace("-", ""))
            docs.put(store, items, {
                "id": f"nt:{i}", "title": title_of(p), "url": p.get("url") or "", "path": title_of(above) if above else "",
                "type": "Notion page", "created_at": stamp(p.get("created_time")), "modified_at": stamp(p.get("last_edited_time")),
            }, text)
            counts["updated" if known else "added"] += 1
    except NotionError as e:
        error = str(e)
        log(f"notion: stopped ({error})")
    store.put_json("data/sources/nt.json", {
        "docs": read, "nothing": sorted(nothing), "counts": counts, "updated_at": int(time.time()), "error": error})
    log(f"notion: {counts}")
    return counts
