"""What docsource does on a GPU, in batches, on Modal's credits instead of Workers AI's free allowance.

Every new post has its caption read by the sync, on Workers AI (pipeline/run.py). When the caption says it all, that's
it. When it doesn't, the post is flagged (needs_ai) and waits here to be watched.

- rules: asked by the sync each time it finishes (.github/workflows/sync.yml). Starts the GPU once BATCH posts wait, or
  once nothing new has come for QUIET, and never for nothing.
- watch: Gemma 4 (vLLM) and Whisper on one GPU, in one start. It looks at the flagged posts and listens to their
  videos, and does your rules (pipeline/rules.py). When the question it's asked has changed (PROMPT_VERSION in
  pipeline/sorting.py), it also goes through older posts once: captions again, then those that need more. It stops
  when that's done, or after WATCH_MINUTES. Results go to ai/ in R2 and join the library at the next sync. Rules
  change posts through the site's own code (lib/actions.js), with a key in R2 (auth/modal-rules/) that the site checks.
- clock: asks the site to start a sync every hour, and to think over what it was told about you. GitHub's own hourly schedule skips most of its turns.

Deployed by .github/workflows/brain.yml, which also tells the site it's there (config/modal.json).
"""

import json
import os
import secrets
import time
from concurrent.futures import ThreadPoolExecutor

import modal

from cloud import sort_backlog as job

APP_NAME = "docsource-brain"
SITE_URL = os.environ.get("SITE_URL", "https://docsource.pages.dev").rstrip("/")
BATCH = 30          # posts waiting that are worth a start, which alone costs as much as watching 75
QUIET = 4 * 3600    # seconds: with fewer, it starts once nothing new has come for this long. At most 6 starts a day
WATCH_MINUTES = 50  # what's left waits for the next sync

models = modal.Volume.from_name("docsource-models", create_if_missing=True)  # weights, kept between starts
gpu_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .uv_pip_install("vllm==0.35.0", "boto3", "requests")
    .env({"HF_HOME": "/models/hf", "VLLM_CACHE_ROOT": "/models/vllm", "VLLM_LOGGING_LEVEL": "WARNING",
          "TOKENIZERS_PARALLELISM": "false", "SITE_URL": SITE_URL})
    .add_local_python_source("pipeline", "cloud")
)
light_image = (
    modal.Image.debian_slim(python_version="3.12")
    .uv_pip_install("boto3", "requests")
    .env({"SITE_URL": SITE_URL})
    .add_local_python_source("pipeline", "cloud")
)
r2_secret = modal.Secret.from_name("docsource-r2")
app = modal.App(APP_NAME)


class Site:
    """The site's /api/search-sync, with a key in R2 that lets this job change posts (lib/sync-key.js)."""

    def __init__(self, store: job.R2):
        self.store = store
        self.key = secrets.token_hex(32)
        store.put_json(f"auth/modal-rules/{self.key}.json", {"created": int(time.time())})

    def call(self, op: str, **body) -> dict:
        import requests

        for attempt in range(3):
            r = requests.post(f"{SITE_URL}/api/search-sync", json={"op": op, **body},
                              headers={"x-docsource-key": self.key}, timeout=300)  # thinking takes a while
            if r.status_code < 500 or attempt == 2:
                break
            time.sleep(5 * (attempt + 1))
        if r.status_code != 200:
            raise RuntimeError(f"search-sync {op} answered {r.status_code}: {r.text[:200]}")
        return r.json()

    def close(self) -> None:
        self.store.delete(f"auth/modal-rules/{self.key}.json")


# ---------- what waits, and doing it (tested in tests/test_cloud_backlog.py) ----------

def waiting(store, items: dict[str, dict], failed: set[str]) -> dict:
    """look: posts to watch. read: captions to read first, which decides whether to. rules: (rule, post) to check, and
    backfill: rules due for older posts. Newest first. What failed before is left out."""
    from pipeline import rules as logic, search, sorting

    site, skip = search.site_state(store), job.pending_ids(store.keys("ai/")) | failed
    look, read = [], []
    for i, it in sorted(items.items(), key=lambda x: x[1].get("saved_at") or 0, reverse=True):
        if it.get("status") != "ok" or not job.media_of(it) or i in skip or i in site["deleted"] or i in site["bin"]:
            continue
        if it.get("needs_ai"):
            (look if it.get("ai") or it.get("platform") == "up" else read).append(it)
        elif not it.get("doc") and search.is_visible(it, site) and (again := sorting.read_again(it)):
            (read if again == "caption" else look).append(it)
    todo = logic.work(store, items)
    return {"look": look, "read": read, "rules": todo["pairs"], "backfill": todo["backfill"]}


def time_to_start(todo: dict, last: dict, now: float) -> bool:
    """last: the run before (data/watch.json), with when it started, when it finished and whether all went well."""
    posts = {it["id"]: it for it in todo["look"] + todo["read"] + [it for _, it in todo["rules"]]}
    since = now - (last.get("started") or 0)
    if not posts or (not last.get("finished") and since < (WATCH_MINUTES + 15) * 60):
        return False  # nothing to do, or it's at it now
    if len(posts) >= BATCH and last.get("ok", True):
        return True
    return since >= QUIET and now - max(it.get("fetched_at") or 0 for it in posts.values()) >= QUIET


def work_through(store, items: dict[str, dict], failed: set[str], site: Site, say, hear, deadline: float) -> dict:
    """Everything that waits. Returns how many of each, and what failed (not tried again)."""
    from pipeline import rules as logic, sorting

    todo, bad = waiting(store, items, failed), []
    status = {"state": "sorting", "started_at": int(time.time()), "total": len(todo["look"]) + len(todo["read"]), "sorted": 0, "watched": 0}

    def report(**more) -> None:
        status.update(updated_at=int(time.time()), **more)
        store.put_json("data/ai_job.json", status)

    def save(pair: tuple) -> bool:
        it, ai = pair
        again = not it.get("needs_ai")
        if again:  # you've seen it since: only how it's shown and its text get better, not where it is
            ai = {**ai, **{k: it["ai"][k] for k in ("category", "useful") if k in it["ai"]}}
        try:
            store.put_json(job.result_key(it["id"]), {"id": it["id"], "ai": ai, "again": again, "saved_at": int(time.time() * 1000)})
        except Exception as e:  # it still waits, so the next run does it
            print(f"one wasn't saved ({type(e).__name__})", flush=True)
            return False
        it["ai"], it["needs_ai"] = ai, False  # the rules see it as it is now
        return True

    def keep(pairs: list) -> int:
        with ThreadPoolExecutor(16) as pool:
            kept = sum(pool.map(save, pairs))
        status["sorted"] += kept
        return kept

    def watched(pairs: list) -> None:
        status["watched"] += keep([(it, ai) for it, ai in pairs if ai])
        bad.extend(it["id"] for it, ai in pairs if not ai)
        report()

    report()
    look = list(todo["look"])
    for start in range(0, len(todo["read"]), job.TEXT_CHUNK):
        batch, enough = todo["read"][start:start + job.TEXT_CHUNK], []
        for it, ai in zip(batch, job.answers(say([job.caption_conversation(it) for it in batch], json=sorting.CAPTION_SCHEMA))):
            if not ai or not sorting.caption_is_enough(ai, it):
                look.append(it)
            else:  # one read before stays as it is
                enough.append((it, {**it["ai"], "prompt": sorting.PROMPT_VERSION} if it.get("ai") else job.full_result(ai, "", "caption")))
        keep(enough)
        report()
    print(f"captions read: {len(todo['read'])}, to watch: {len(look)}", flush=True)
    job.look_and_listen(store, look, say, hear, watched, deadline)
    check = lambda convs: [(t or "unsure").strip().lower() for t in say(convs, max_tokens=4, temperature=0, choice=["yes", "no", "unsure"])]
    done = logic.run(store, items, site, check=check, deadline=deadline + 180)
    report(state="done", finished_at=int(time.time()), rules=done, failed=len(bad))
    return {**status, "bad": bad}


def _items(store) -> dict[str, dict]:
    return {it["id"]: it for it in (store.get_json("data/index.json", None) or {}).get("items") or []}


@app.function(gpu="A100-80GB", image=gpu_image, volumes={"/models": models}, secrets=[r2_secret], cpu=8.0, memory=32768,
              timeout=(WATCH_MINUTES + 15) * 60, scaledown_window=2, max_containers=1)
def watch() -> dict:
    started, store = time.time(), job.R2()
    last = {**(store.get_json("data/watch.json", None) or {}), "started": int(started), "finished": None, "ok": False}
    store.put_json("data/watch.json", last)
    site = Site(store)
    try:
        say = job.thinker()
        print(f"model ready in {time.time() - started:.0f}s", flush=True)
        done = work_through(store, _items(store), set(last.get("failed") or []), site, say, job.listener(), started + WATCH_MINUTES * 60)
        last.update(ok=not done["rules"]["failed"], failed=[*(last.get("failed") or []), *done.pop("bad")][-2000:])
        models.commit()
        print(f"{json.dumps(done)} in {time.time() - started:.0f}s", flush=True)
        return done
    except Exception as e:
        store.put_json("data/ai_job.json", {"state": "failed", "error": f"{type(e).__name__}: {str(e)[:300]}", "updated_at": int(time.time())})
        raise
    finally:
        store.put_json("data/watch.json", {**last, "finished": int(time.time())})
        site.close()


@app.function(image=light_image, secrets=[r2_secret], timeout=3600, max_containers=1)
def rules() -> dict:
    """After each sync: starts the GPU when enough waits, or has waited long enough."""
    from pipeline import rules as logic

    store = job.R2()
    # Tidy one-time keys the site left (a call that never reached here)
    for key in store.keys("auth/modal-call/"):
        if (store.age(key) or 0) > 3600:
            store.delete(key)
    items, last = _items(store), store.get_json("data/watch.json", None) or {}
    todo = waiting(store, items, set(last.get("failed") or []))
    start = time_to_start(todo, last, time.time())
    if start:
        store.put_json("data/watch.json", {**last, "started": int(time.time()), "finished": None})
        watch.spawn()
    elif todo["backfill"] and not todo["rules"]:  # no older posts for a new rule: that only needs noting
        logic.run(store, items, None, check=lambda convs: [])
    found = {**{k: len(v) for k, v in todo.items()}, "started": start}
    print(found, flush=True)
    return found


# ---------- the hourly sync ----------

@app.function(image=light_image, secrets=[r2_secret], timeout=1500, schedule=modal.Cron("47 * * * *"))
def clock() -> dict:
    """The site starts it (lib/github.js), unless one is running or has just finished."""
    site = Site(job.R2())
    try:
        said = site.call("sync")
        for _ in range(10):  # think over what it was told since (lib/memory.js), a batch at a time
            if not site.call("think").get("more"):
                break
    finally:
        site.close()
    print(f"sync: {said.get('reason')}", flush=True)
    return said


@app.local_entrypoint()
def main():
    """modal run cloud/brain.py: everything that waits, now."""
    print(watch.remote())
