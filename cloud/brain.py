"""What docsource does on a GPU, once a night, on Modal's credits instead of Workers AI's free allowance.

- night: Gemma 4 (vLLM) and Whisper on one GPU, in one start. It looks at the posts that came in and listens to
  their videos, looks again at posts kept as text that only had their caption read, writes down what's said in
  videos search doesn't know yet, and does your rules (pipeline/rules.py). It stops when that's done, or after
  NIGHT_MINUTES. Results go to ai/ in R2 and join the library at the next sync.
- rules: started by the sync each time it finishes (.github/workflows/sync.yml). At night, if there's anything to
  do, it starts the GPU, once. It changes posts through the site's own code (lib/actions.js), with a key in R2
  (auth/modal-rules/) that the site checks.
- clock: asks the site to start a sync every hour, and to think over what it was told about you. GitHub's own hourly schedule skips most of its turns.

During the day new posts only have their captions read, on Workers AI (pipeline/run.py), which also plans what
you tell the AI to do (functions/api/instruct.js).
Deployed by .github/workflows/brain.yml, which also tells the site it's there (config/modal.json).
"""

import json
import os
import secrets
import time

import modal

from cloud import sort_backlog as job

APP_NAME = "docsource-brain"
SITE_URL = os.environ.get("SITE_URL", "https://docsource.pages.dev").rstrip("/")
NIGHT_HOUR = 20      # shortcut: from 20:00 UTC (1:30 in India), the same for everyone. A setting when someone lives elsewhere
NIGHT_MINUTES = 15   # what's left waits for the next night
LOOKS = 200          # posts looked at in a night, new ones first
LISTENS = 100        # videos search doesn't know yet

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


# ---------- the night (tested in tests/test_cloud_backlog.py) ----------

def night_work(store, items: dict[str, dict], failed: set[str]) -> dict:
    """look: new posts, then ones kept as text from their caption alone. listen: videos search doesn't know yet.
    rules: (rule, post) to check, and backfill: rules due for older posts. Newest first. What failed before is left out."""
    from pipeline import rules as logic, search

    site, waiting = search.site_state(store), job.pending_ids(store.keys("ai/")) | failed
    posts = sorted((it for i, it in items.items() if it.get("status") == "ok" and job.media_of(it)
                    and i not in waiting and i not in site["deleted"] and i not in site["bin"]),
                   key=lambda it: it.get("saved_at") or 0, reverse=True)
    new = [it for it in posts if it.get("needs_ai")]
    unseen = [it for it in posts if not it.get("needs_ai") and it.get("platform") != "up" and (it.get("ai") or {}).get("step") == "caption"
              and search.display_of(it, site) == "content" and search.is_visible(it, site)]
    look = (new + unseen)[:LOOKS]
    known = set(store.keys("search/segments/")) | {search.segments_key(i) for i in failed | {it["id"] for it in look}}
    todo = logic.work(store, items)
    return {"look": look, "listen": job.videos_to_transcribe(list(items.values()), site, known, LISTENS),
            "rules": todo["pairs"], "backfill": todo["backfill"]}


def do_night(store, items: dict[str, dict], failed: set[str], site: Site, say, hear, deadline: float) -> dict:
    """Everything night_work found. Returns how many of each, and what failed (not tried again)."""
    from pipeline import rules as logic

    todo, bad = night_work(store, items, failed), []
    status = {"state": "sorting", "started_at": int(time.time()), "total": len(todo["look"]), "sorted": 0, "heard": 0}

    def report(**more) -> None:
        status.update(updated_at=int(time.time()), **more)
        store.put_json("data/ai_job.json", status)

    def looked(pairs: list) -> None:
        for it, ai in pairs:
            if not ai:
                bad.append(it["id"])
                continue
            again = not it.get("needs_ai")
            if again:  # you've seen it since: only how it's shown and its text get better, not where it is
                ai = {**ai, **{k: it["ai"][k] for k in ("category", "useful") if k in it["ai"]}}
            store.put_json(job.result_key(it["id"]), {"id": it["id"], "ai": ai, "again": again, "saved_at": int(time.time() * 1000)})
            it["ai"], it["needs_ai"] = ai, False  # the rules see it as it is now
            status["sorted"] += 1
        report()

    def heard(pairs: list) -> None:
        bad.extend(it["id"] for it, ok in pairs if not ok)
        status["heard"] += len(pairs)

    report()
    job.look_and_listen(store, todo["look"], say, hear, looked, deadline)
    job.transcribe(store, todo["listen"], hear, heard, deadline)
    check = lambda convs: [(t or "unsure").strip().lower() for t in say(convs, max_tokens=4, temperature=0, choice=["yes", "no", "unsure"])]
    done = logic.run(store, items, site, check=check, deadline=deadline + 180)
    report(state="done", finished_at=int(time.time()), rules=done, failed=len(bad))
    return {**status, "bad": bad}


def _items(store) -> dict[str, dict]:
    return {it["id"]: it for it in (store.get_json("data/index.json", None) or {}).get("items") or []}


@app.function(gpu="A100-80GB", image=gpu_image, volumes={"/models": models}, secrets=[r2_secret], cpu=8.0, memory=32768,
              timeout=(NIGHT_MINUTES + 10) * 60, scaledown_window=2, max_containers=1)
def night() -> dict:
    started, store = time.time(), job.R2()
    site = Site(store)
    try:
        last = store.get_json("data/night.json", None) or {}
        say = job.thinker()
        print(f"model ready in {time.time() - started:.0f}s", flush=True)
        done = do_night(store, _items(store), set(last.get("failed") or []), site, say, job.listener(), started + NIGHT_MINUTES * 60)
        store.put_json("data/night.json", {**last, "failed": [*(last.get("failed") or []), *done.pop("bad")][-2000:]})
        models.commit()
        print(f"{json.dumps(done)} in {time.time() - started:.0f}s", flush=True)
        return done
    except Exception as e:
        store.put_json("data/ai_job.json", {"state": "failed", "error": f"{type(e).__name__}: {str(e)[:300]}", "updated_at": int(time.time())})
        raise
    finally:
        site.close()


@app.function(image=light_image, secrets=[r2_secret], timeout=3600, max_containers=1)
def rules() -> dict:
    """After each sync: at night, once, starts the GPU if there's work for it."""
    from pipeline import rules as logic

    store = job.R2()
    # Tidy one-time keys the site left (a call that never reached here)
    for key in store.keys("auth/modal-call/"):
        if (store.age(key) or 0) > 3600:
            store.delete(key)
    utc, last = time.gmtime(), store.get_json("data/night.json", None) or {}
    today = time.strftime("%Y-%m-%d", utc)
    if utc.tm_hour < NIGHT_HOUR or last.get("day") == today:
        return {"waiting": "for the night"}
    items = _items(store)
    todo = night_work(store, items, set(last.get("failed") or []))
    if todo["look"] or todo["listen"] or todo["rules"]:
        store.put_json("data/night.json", {**last, "day": today})
        night.spawn()
    elif todo["backfill"]:  # no older posts for a new rule: that only needs noting
        logic.run(store, items, None, check=lambda convs: [])
    found = {k: len(v) for k, v in todo.items()}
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
    """modal run cloud/brain.py: a night's work now, on a GPU."""
    print(night.remote())
