"""Someone's own accounts (lib/cloud.js): their Cloudflare one, where their library lives, and their Modal one.

  become()    from here on this run is about the library in PERSON's own account, if they have one
  connect()   sets up what they connected, moves over what they had, and says how it went (auth/cloud/<who>.json)
  update()    gives everyone's Worker (and Modal) the latest code
  rules()     starts their rules, on their own Modal if they connected it

What goes wrong is written to auth/cloud/<who>.json for them to read. The log is public: it only gets their id.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

from . import analyze, config
from .store import R2Store, Within, open_root, others

NAME, INDEX = "docsource", "docsource-search"  # the bucket, database and Worker; and the search index
CODE = Path("build/index.js")  # functions/, compiled (.github/workflows/connect.yml)
ROOT = Path(__file__).resolve().parent.parent


class Trouble(Exception):
    """Something they can read, and maybe do something about."""


def file_of(who: str) -> str:
    return f"auth/cloud/{who}.json"


def secret_of(token: str) -> str:  # a Cloudflare token's storage key: its id, and this
    import hashlib

    return hashlib.sha256(token.encode()).hexdigest()


def become() -> None:
    if not config.PERSON:
        return
    root, who = open_root(), config.PERSON
    own = root.get_json(file_of(who), None) or {}
    if own.get("live"):
        _be(own)
        try:
            open_root().get_json("data/state.json", None)
        except Exception as e:
            if (getattr(e, "response", None) or {}).get("Error", {}).get("Code") not in ("401", "403", "AccessDenied", "Unauthorized", "InvalidAccessKeyId", "SignatureDoesNotMatch"):
                raise
            root.put_json(file_of(who), {**own, "state": "problem", "why": "Cloudflare doesn't accept the token any more, so nothing new comes in. Make a new one and paste it here"})
            print("Their token doesn't work any more: they can read that on the site")
            sys.exit(0)
    elif own.get("state") == "setting up" and time.time() * 1000 - own.get("at", 0) < 2 * 3600e3:
        print("Their own account is being set up: the next sync does this")
        sys.exit(0)  # connect() is about to copy the library


def _be(own: dict) -> None:
    config.R2_ACCOUNT_ID, config.R2_ACCESS_KEY_ID, config.R2_SECRET_ACCESS_KEY = own["account"], own["id"], secret_of(own["token"])
    config.R2_BUCKET, config.SITE_URL, config.CF_AI_TOKEN, config.PERSON = NAME, own["url"], None, ""


class Cloudflare:
    def __init__(self, account: str, token: str):
        self.at = f"https://api.cloudflare.com/client/v4/accounts/{account}"
        self.s = requests.Session()
        self.s.headers["Authorization"] = f"Bearer {token}"

    def ask(self, method: str, path: str, ok: tuple = (), **body):
        """The answer, or None when it failed with one of the statuses in `ok`."""
        for attempt in range(4):
            r = self.s.request(method, self.at + path, timeout=120, **body)
            if r.status_code not in (429, 500, 502, 503, 504):
                break
            time.sleep(5 * (attempt + 1))
        try:
            said = r.json()
        except ValueError:
            said = {}
        if r.ok and said.get("success", True):
            return said.get("result")
        if r.status_code in ok:
            return None
        why = "; ".join(str(e.get("message")) for e in said.get("errors") or [])[:200] or f"error {r.status_code}"
        raise Trouble(f"Cloudflare said no to {path.split('/')[1]}: {why}")

    def set_up(self, who: str, key: str) -> str:
        """Everything a library needs, made if it isn't there yet. Returns the Worker's address."""
        if self.ask("GET", f"/r2/buckets/{NAME}", ok=(404,)) is None:
            self.ask("POST", "/r2/buckets", json={"name": NAME})
        found = [d for d in self.ask("GET", f"/d1/database?name={NAME}") or [] if d["name"] == NAME]
        db = (found[0] if found else self.ask("POST", "/d1/database", json={"name": NAME}))["uuid"]
        self.ask("POST", f"/d1/database/{db}/query", json={"sql": (ROOT / "schema/search.sql").read_text()})
        if self.ask("GET", f"/vectorize/v2/indexes/{INDEX}", ok=(404, 410)) is None:
            self.ask("POST", "/vectorize/v2/indexes", json={"name": INDEX, "config": {"dimensions": 256, "metric": "cosine"}})
        self.deploy(who, key, db)
        home = (self.ask("GET", "/workers/subdomain", ok=(404,)) or {}).get("subdomain")
        if not home:
            home = self.ask("PUT", "/workers/subdomain", json={"subdomain": f"docsource-{secrets.token_hex(5)}"})["subdomain"]
        self.ask("POST", f"/workers/scripts/{NAME}/subdomain", json={"enabled": True, "previews_enabled": False})
        return f"https://{NAME}.{home}.workers.dev"

    def deploy(self, who: str, key: str, db: str | None = None) -> None:
        db = db or next(d["uuid"] for d in self.ask("GET", f"/d1/database?name={NAME}") if d["name"] == NAME)
        about = {"main_module": "index.js", "compatibility_date": "2026-12-01", "bindings": [
            {"type": "r2_bucket", "name": "MEDIA", "bucket_name": NAME}, {"type": "d1", "name": "DB", "id": db},
            {"type": "vectorize", "name": "VECTORS", "index_name": INDEX}, {"type": "ai", "name": "AI"},
            {"type": "secret_text", "name": "KEY", "text": key}, {"type": "plain_text", "name": "WHO", "text": who},
            {"type": "plain_text", "name": "HOME", "text": config.SITE_URL}]}
        self.ask("PUT", f"/workers/scripts/{NAME}", files={"metadata": (None, json.dumps(about), "application/json"),
                                                          "index.js": ("index.js", CODE.read_bytes(), "application/javascript+module")})


def _call(own: dict, who: str, method: str, path: str, **body) -> requests.Response:
    """Their Worker, as the site asks it (lib/cloud.js forward)."""
    said = requests.utils.quote(json.dumps({"key": own["key"], "who": who, "email": ""}), safe="")
    return requests.request(method, own["url"] + path, headers={"x-docsource-site": said}, timeout=180, **body)


def _awake(own: dict, who: str) -> None:
    """A new address takes a few minutes to work everywhere."""
    for _ in range(40):
        try:
            if _call(own, who, "GET", "/api/meta").ok:
                return
        except requests.RequestException:
            pass
        time.sleep(10)
    raise Trouble("Your part of docsource is there, but it doesn't answer yet. Press Connect again in a few minutes")


def _wait_for_sync(old) -> None:
    """One that's writing to the library. No new one starts meanwhile (become)."""
    for _ in range(180):
        running = (old.get_json("data/state.json", None) or {}).get("running")
        if not running or time.time() - running.get("updated_at", 0) > 2 * 3600:
            return
        time.sleep(20)


def move(root, who: str, own: dict, new) -> int:
    """Copies what they had with the owner to their own account. What was copied stays where it was, too."""
    from . import search

    old = Within(root, who)
    keys = [k for k in old.list("") if k not in ("data/lock.json", "data/sync_asked.json", "search/state.json", "search/status.json")]

    def copy(key: str) -> None:
        new.put_bytes(key, old.get_bytes(key))

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(copy, keys))
    missing = set(keys) - set(new.list(""))
    if missing:
        raise Trouble(f"{len(missing)} files couldn't be copied. Press Connect again")
    try:
        kept = search.Site(analyze._site_proof).call("memories")
    finally:
        analyze.finish()
    rows = kept["memories"]
    for i in range(0, max(len(rows), 1), 50):
        r = _call(own, who, "POST", "/api/search-sync", json={"op": "memories", "put": {"memories": rows[i:i + 50], "about_you": kept["about_you"] if i == 0 else []}})
        if not r.ok:
            raise Trouble("What it remembers about you couldn't be copied. Press Connect again")
    return len(keys)


def _modal(own: dict) -> None:
    """The GPU's jobs (cloud/brain.py) in their Modal account, which find everything in their Cloudflare one."""
    env = {**{k: v for k, v in os.environ.items() if not k.startswith(("R2_", "MODAL_"))}, "MODAL_TOKEN_ID": own["modal"]["id"], "MODAL_TOKEN_SECRET": own["modal"]["secret"],
           "SITE_URL": own["url"], "PYTHONPATH": str(ROOT), "R2_ACCOUNT_ID": own["account"], "R2_ACCESS_KEY_ID": own["id"], "R2_SECRET_ACCESS_KEY": secret_of(own["token"]), "R2_BUCKET": NAME}
    given = [f"{k}={env[k]}" for k in ("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET")]
    for step in (["modal", "secret", "create", "docsource-r2", "--force", *given], ["modal", "deploy", "cloud/brain.py"], [sys.executable, "cloud/publish.py"]):
        r = subprocess.run(step, cwd=ROOT, env=env, capture_output=True, text=True, timeout=900)
        if r.returncode:
            said = re.sub(r"[^\x20-\x7e]+", " ", r.stderr or r.stdout).strip()
            if re.search(r"token|auth", said, re.I) and step[1] == "secret":
                raise Trouble("Modal didn't accept that token. Make a new one and paste both parts")
            raise Trouble(f"Modal stopped: {said[-200:]}")


def connect() -> None:
    who, root = config.PERSON, open_root()

    def note(part: str | None = None, **changes) -> dict:
        now = root.get_json(file_of(who))
        (now[part] if part else now).update(changes)
        root.put_json(file_of(who), now)
        return now

    own, trouble = root.get_json(file_of(who)), False
    if own["state"] != "ready":
        try:
            if not own.get("key"):
                own = note(key=secrets.token_hex(32))
            own = note(url=Cloudflare(own["account"], own["token"]).set_up(who, own["key"]))
            _awake(own, who)
            if not own.get("live"):
                _wait_for_sync(Within(root, who))
                note(moving=True)
                time.sleep(5)  # a change that was on its way
                print(f"{who}: moved {move(root, who, own, R2Store(own['account'], own['id'], secret_of(own['token']), NAME))} files")
            own = note(state="ready", why="", live=True, moving=False)
            print(f"{who}: Cloudflare is ready")
        except Exception as e:
            trouble = True
            own = note(state="problem", why=str(e) if isinstance(e, Trouble) else f"Something went wrong ({type(e).__name__}). Press Connect again", moving=False)
    if own.get("live") and (own.get("modal") or {}).get("state") not in (None, "ready"):
        try:
            _modal(own)
            note("modal", state="ready", why="", live=True)
            print(f"{who}: Modal is ready")
        except Exception as e:
            trouble = True
            note("modal", state="problem", why=str(e) if isinstance(e, Trouble) else f"Something went wrong ({type(e).__name__}). Try again")
    if own.get("live"):  # brings in, and makes findable, what's there. Waits for this run to end
        requests.post(f"{config.SITE_URL}/api/start", headers={"x-docsource-who": who, "x-docsource-key": own["key"]}, timeout=60)
    if trouble:
        sys.exit(f"{who}: there was a problem, which they can read on the site")


def update() -> None:
    root, failed = open_root(), []
    for who in others(root):
        own = root.get_json(file_of(who), None) or {}
        if not own.get("live"):
            continue
        try:
            Cloudflare(own["account"], own["token"]).deploy(who, own["key"])
            if (own.get("modal") or {}).get("live"):
                _modal(own)
            print(f"{who}: updated")
        except Exception as e:
            failed.append(who)
            print(f"::warning::{who} couldn't be updated ({type(e).__name__})")
    if failed:
        sys.exit(1)


def rules() -> None:
    """Starts them and returns at once."""
    who = config.PERSON
    own = (open_root().get_json(file_of(who), None) or {}) if who else {}
    if (own.get("modal") or {}).get("live"):
        os.environ.update(MODAL_TOKEN_ID=own["modal"]["id"], MODAL_TOKEN_SECRET=own["modal"]["secret"])
        who = ""  # on their own Modal, theirs is the only library
    if not os.environ.get("MODAL_TOKEN_ID"):
        return print("No Modal token: rules skipped")
    import modal

    modal.Cls.from_name("docsource-brain", "Rules")(who=who).run.spawn()
    print("Rules job started on Modal")
