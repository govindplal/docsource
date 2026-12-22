"""Local preview of the site: serves site/ plus the same /api and /media routes the
Cloudflare Pages Functions provide, backed by LOCAL_STORE. No password locally."""
from __future__ import annotations

import json
import mimetypes
import re
import time
from email.parser import BytesParser
from email.policy import default as email_policy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .store import open_store

SITE = Path(__file__).resolve().parent.parent / "site"


def meta(store) -> dict:
    state = store.get_json("data/state.json", {})
    return {
        "overrides": store.get_json("data/overrides.json", {}),
        "keep": store.get_json("data/keep.json", {}),
        "groups": store.get_json("data/groups.json", {}),
        "deleted": (store.get_json("data/deleted.json", {}) or {}).get("ids", []),
        "not_saved": (store.get_json("data/not_saved.json", {}) or {}).get("ids", []),
        "status": {
            "last_run": state.get("last_run"),
            "running": state.get("running"),
            "queue": len(store.get_json("data/queue.json", [])),
            "inbox": len([k for k in store.list("inbox/") if not k.startswith("inbox/done/")]),
            "ai_job": store.get_json("data/ai_job.json", None),
            "search": store.get_json("search/status.json", None),
            "search_job": store.get_json("data/search_job.json", None),
        },
    }


def local_search(store, q: str) -> list[dict]:
    """Words only, like /api/search's D1 half: every word must appear in one passage."""
    from . import search

    terms = [t for t in re.findall(r"\w+", q.lower()) if t]
    if not terms:
        return []
    deleted = set((store.get_json("data/deleted.json", {}) or {}).get("ids") or [])
    found = []
    for it in (store.get_json("data/index.json", {}) or {}).get("items", []):
        if it.get("status") != "ok" or it["id"] in deleted:
            continue
        segs = store.get_json(search.segments_key(it["id"]), None)
        for kind, media, start, text in search.passages(it, segs):
            low = text.lower()
            if all(t in low for t in terms):
                at = low.index(terms[0])
                snip = text[max(0, at - 60):at + 100]
                for t in sorted(set(terms), key=len, reverse=True):
                    snip = re.sub(re.escape(t), lambda m: "\x01" + m.group(0) + "\x02", snip, flags=re.I)
                why = {"k": kind, "s": ("…" if at > 60 else "") + snip}
                if media:
                    why["m"] = media
                if start is not None:
                    why["t"] = start
                found.append((sum(low.count(t) for t in terms), it["id"], why))
                break
    found.sort(key=lambda f: -f[0])
    return [{"id": i, "why": [why]} for _, i, why in found]


class Handler(BaseHTTPRequestHandler):
    store = None

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, body: bytes, ctype="application/json", extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, obj, code=200):
        self._send(code, json.dumps(obj).encode())

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/items":
            data = self.store.get_bytes("data/index.json") or b'{"items":[]}'
            return self._send(200, data)
        if path == "/api/meta":
            return self._json(meta(self.store))
        if path == "/api/search":
            from urllib.parse import parse_qs, urlparse

            q = (parse_qs(urlparse(self.path).query).get("q") or [""])[0]
            return self._json({"q": q, "results": local_search(self.store, q)})
        if path == "/api/ai":
            pending = [k[3:-5].replace("_", ":", 1) for k in self.store.list("ai/") if k.endswith(".json")]
            return self._json({"pending": pending})
        if path.startswith("/media/"):
            return self._media(path[1:])
        if path == "/sort":
            path = "/sort.html"
        file = (SITE / (path.lstrip("/") or "index.html")).resolve()
        if SITE in file.parents and file.is_file():
            ctype = mimetypes.guess_type(file.name)[0] or "application/octet-stream"
            extra = {"Cache-Control": "no-store"}
            if file.name.startswith("sort"):
                extra.update({"Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "credentialless"})
            return self._send(200, file.read_bytes(), ctype, extra)
        return self._send(200, (SITE / "index.html").read_bytes(), "text/html")

    def _media(self, key):
        data = self.store.get_bytes(key)
        if data is None:
            return self._send(404, b"not found", "text/plain")
        ctype = mimetypes.guess_type(key)[0] or "application/octet-stream"
        rng = self.headers.get("Range")
        m = re.match(r"bytes=(\d*)-(\d*)", rng or "")
        if m:
            start = int(m.group(1)) if m.group(1) else len(data) - int(m.group(2))
            end = int(m.group(2)) if m.group(1) and m.group(2) else len(data) - 1
            end = min(end, len(data) - 1)
            return self._send(206, data[start:end + 1], ctype, {
                "Content-Range": f"bytes {start}-{end}/{len(data)}", "Accept-Ranges": "bytes"})
        return self._send(200, data, ctype, {"Accept-Ranges": "bytes"})

    def do_POST(self):
        path = self.path.split("?")[0]
        length = int(self.headers.get("Content-Length") or 0)
        if path == "/api/override":
            body = json.loads(self.rfile.read(length) or b"{}")
            ids = body.get("ids") or [body.get("id")]
            out = {"ok": True}
            if "keep" in body:
                keep = self.store.get_json("data/keep.json", {})
                for i in ids:
                    if body["keep"] in (True, False):
                        keep[i] = body["keep"]
                    else:
                        keep.pop(i, None)
                self.store.put_json("data/keep.json", keep)
                out["keep"] = keep
            if "group" in body:
                groups = self.store.get_json("data/groups.json", {})
                for i in ids:
                    if body["group"]:
                        groups[i] = body["group"].strip()[:60]
                    else:
                        groups.pop(i, None)
                self.store.put_json("data/groups.json", groups)
                out["groups"] = groups
            if "display" in body:
                overrides = self.store.get_json("data/overrides.json", {})
                if body["display"] in ("media", "content"):
                    overrides[ids[0]] = body["display"]
                else:
                    overrides.pop(ids[0], None)
                self.store.put_json("data/overrides.json", overrides)
                out["overrides"] = overrides
            return self._json(out)
        if path == "/api/delete":
            body = json.loads(self.rfile.read(length) or b"{}")
            current = self.store.get_json("data/deleted.json", {}) or {}
            ids = sorted(set(current.get("ids") or []) | set(body.get("ids") or []))
            self.store.put_json("data/deleted.json", {"ids": ids})
            return self._json({"ok": True, "deleted": len(body.get("ids") or [])})
        if path == "/api/ai":
            body = json.loads(self.rfile.read(length) or b"{}")
            ai = body.get("ai") or {}
            if not re.match(r"^(x|ig):[\w-]{1,40}$", str(body.get("id"))) or ai.get("display") not in ("media", "content"):
                return self._json({"error": "bad result"}, 400)
            self.store.put_json("ai/" + body["id"].replace(":", "_", 1) + ".json", {"id": body["id"], "ai": ai})
            return self._json({"ok": True})
        if path == "/api/add":
            raw = self.rfile.read(length)
            msg = BytesParser(policy=email_policy).parsebytes(
                f"Content-Type: {self.headers.get('Content-Type')}\r\n\r\n".encode() + raw)
            stamp = time.strftime("%Y%m%d-%H%M%S")
            added = []
            for part in msg.iter_parts() if msg.is_multipart() else []:
                name, filename = part.get_param("name", header="content-disposition"), part.get_filename()
                payload = part.get_payload(decode=True) or b""
                if name == "links" and payload.strip():
                    self.store.put_bytes(f"inbox/{stamp}-links.txt", payload)
                    added.append("links.txt")
                elif name == "file" and filename and payload:
                    safe = re.sub(r"[^A-Za-z0-9._-]", "_", filename)[-80:]
                    self.store.put_bytes(f"inbox/{stamp}-{safe}", payload)
                    added.append(safe)
            return self._json({"ok": bool(added), "added": added, "dispatched": False})
        return self._send(404, b"{}")


def serve(port: int = 8787) -> None:
    Handler.store = open_store()
    print(f"docsource preview on http://localhost:{port}")
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
