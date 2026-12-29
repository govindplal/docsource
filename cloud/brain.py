"""The AI for planning and rules, on Modal's credits instead of Workers AI's free allowance.

- Brain: Gemma 4 (the same model that sorts the backlog) on an H100 with vLLM. It starts when it's
  needed, stays up IDLE_SECONDS after its last job, then stops, so it costs nothing while idle.
- web: what the site calls (functions/api/instruct.js). POST /plan starts a plan and answers with a
  call id at once; GET /result says when it's ready; POST /warm starts the GPU while you type.
  The site proves itself with a one-time key it writes to R2 (auth/modal-call/), so no new secret.
- Rules: started by the sync each time it finishes (.github/workflows/sync.yml). Does your rules to
  posts that fit (pipeline/rules.py): new posts in batches, and older posts once you've been away. It
  changes posts through the site's own code (lib/actions.js), with a key in R2 (auth/modal-rules/)
  that the site checks.
- clock: asks the site to start a sync every hour, and to think over what it was told about you. GitHub's own hourly schedule skips most of its turns.

Deployed by .github/workflows/brain.yml, which also tells the site its address (config/modal.json).
"""

import hashlib
import json
import os
import re
import secrets
import time

import modal

try:  # the web endpoint's image has FastAPI; the GPU's doesn't need it
    from fastapi import FastAPI, HTTPException, Request
except ImportError:
    FastAPI = HTTPException = Request = None

APP_NAME = "docsource-brain"
VERSION = "8"  # bump to see a deploy has taken over (GET /version)
MODEL = "google/gemma-4-26B-A4B-it"
IDLE_SECONDS = 300  # the GPU stops 5 minutes after its last job
SITE_URL = os.environ.get("SITE_URL", "https://docsource.pages.dev").rstrip("/")

models = modal.Volume.from_name("docsource-models", create_if_missing=True)  # weights, kept between starts
gpu_image = (
    modal.Image.debian_slim(python_version="3.12")
    .uv_pip_install("vllm==0.35.0")
    .env({"HF_HOME": "/models/hf", "VLLM_CACHE_ROOT": "/models/vllm", "VLLM_LOGGING_LEVEL": "WARNING",
          "TOKENIZERS_PARALLELISM": "false"})
)
light_image = (
    modal.Image.debian_slim(python_version="3.12")
    .uv_pip_install("boto3", "requests", "fastapi[standard]")
    .env({"SITE_URL": SITE_URL})
    .add_local_python_source("pipeline")
)
r2_secret = modal.Secret.from_name("docsource-r2")
app = modal.App(APP_NAME)


# ---------- the model ----------

@app.cls(gpu="H100", image=gpu_image, volumes={"/models": models}, scaledown_window=IDLE_SECONDS,
         timeout=3600, max_containers=1)
class Brain:
    @modal.enter()
    def load(self):
        from vllm import LLM

        started = time.time()
        # Text only (no pictures): starts faster and leaves the GPU's memory to the words. Compiled, with
        # CUDA graphs for small batches, so a plan takes seconds (the compiled kernels stay in the volume)
        self.llm = LLM(model=MODEL, max_model_len=8192, gpu_memory_utilization=0.88,
                       limit_mm_per_prompt={"image": 0}, enable_prefix_caching=True, max_num_seqs=128,
                       compilation_config={"cudagraph_capture_sizes": [1, 2, 4, 8, 16, 32, 64]})
        models.commit()
        print(f"model ready in {time.time() - started:.0f}s", flush=True)

    def _chat(self, conversations: list, params) -> list[str]:
        outs = self.llm.chat(conversations, params, use_tqdm=False, chat_template_kwargs={"enable_thinking": False})
        return [o.outputs[0].text for o in outs]

    @modal.method()
    def ping(self) -> bool:
        return True

    @modal.method()
    def plan(self, messages: list, schema: dict) -> str:
        """One plan as JSON text. It lists each part of what you said first: if a part has no action in
        the checklist (it said "tag it" but tagged nothing), it's asked again, and the most complete
        answer wins."""
        from vllm import SamplingParams
        from vllm.sampling_params import StructuredOutputsParams

        best, best_missing = "", None
        for temperature in (0.1, 0.5, 0.8):
            params = SamplingParams(temperature=temperature, max_tokens=700, structured_outputs=StructuredOutputsParams(
                json=schema, disable_any_whitespace=True))
            text = self._chat([messages], params)[0]
            try:
                missing = parts_missing(json.loads(text))
            except (ValueError, AttributeError, TypeError):
                continue
            if best_missing is None or missing < best_missing:
                best, best_missing = text, missing
            if missing == 0:
                break
        return best

    @modal.method()
    def check(self, conversations: list) -> list[str]:
        """yes, no or unsure for each conversation, all in one batch."""
        from vllm import SamplingParams
        from vllm.sampling_params import StructuredOutputsParams

        if not conversations:
            return []
        params = SamplingParams(temperature=0, max_tokens=4,
                                structured_outputs=StructuredOutputsParams(choice=["yes", "no", "unsure"]))
        return [t.strip().lower() for t in self._chat(conversations, params)]


# Which checklist field each part of an instruction needs, by its words (the first that fits)
CUES = [
    (("tag",), lambda p: (p.get("tags") or {}).get("add") or (p.get("tags") or {}).get("remove")),
    (("list",), lambda p: (p.get("list") or {}).get("add")),
    (("group",), lambda p: (p.get("group") or {}).get("change")),
    (("show it as", "show as", "as text", "as media"), lambda p: p.get("show_as")),
    (("hide", "unhide", "keep it in the library"), lambda p: p.get("keep")),
    (("bin", "remove", "delete", "get rid", "trash"), lambda p: p.get("bin")),
]


def parts_missing(plan: dict) -> int:
    """How many of the parts it listed have nothing in the checklist."""
    missing = 0
    for part in plan.get("parts") or []:
        words = str(part).lower()
        for cues, done in CUES:
            if any(c in words for c in cues):
                missing += 0 if done(plan) else 1
                break
    return missing


# ---------- R2 and the site ----------

class R2:
    """The bucket, or one person's part of it (lib/people.js)."""

    def __init__(self, who: str = ""):
        import boto3

        self.who, self.at = who, f"people/{who}/" if who else ""
        self.bucket = os.environ.get("R2_BUCKET") or "docsource"
        account, key, secret = (os.environ[f"R2_{k}"] for k in ("ACCOUNT_ID", "ACCESS_KEY_ID", "SECRET_ACCESS_KEY"))
        own = R2().get_json(f"auth/cloud/{who}.json", None) or {} if who else {}
        if own.get("live"):  # in a Cloudflare account of their own (lib/cloud.js)
            self.at, self.bucket = "", "docsource"
            account, key, secret = own["account"], own["id"], hashlib.sha256(own["token"].encode()).hexdigest()
        self.s3 = boto3.client("s3", endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
                               aws_access_key_id=key, aws_secret_access_key=secret, region_name="auto")

    def get_json(self, key: str, default=None):
        try:
            return json.loads(self.s3.get_object(Bucket=self.bucket, Key=self.at + key)["Body"].read())
        except self.s3.exceptions.NoSuchKey:
            return default

    def put_json(self, key: str, data) -> None:
        self.s3.put_object(Bucket=self.bucket, Key=self.at + key, Body=json.dumps(data, ensure_ascii=False).encode(),
                           ContentType="application/json")

    def age(self, key: str) -> float | None:
        """Seconds since the file was written, or None if there's no such file."""
        try:
            head = self.s3.head_object(Bucket=self.bucket, Key=self.at + key)
        except Exception:
            return None
        return time.time() - head["LastModified"].timestamp()

    def delete(self, key: str) -> None:
        self.s3.delete_object(Bucket=self.bucket, Key=self.at + key)

    def keys(self, prefix: str) -> list[str]:
        out = []
        for page in self.s3.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=self.at + prefix):
            out += [o["Key"][len(self.at):] for o in page.get("Contents", [])]
        return out


class Site:
    """The site's /api/search-sync, with a key in R2 that lets this job change posts (lib/sync-key.js)."""

    def __init__(self, store: R2, who: str = ""):
        self.store, self.who = store, who  # the whole bucket, and whose library it's about
        self.key = secrets.token_hex(32)
        store.put_json(f"auth/modal-rules/{self.key}.json", {"created": int(time.time())})

    def call(self, op: str, **body) -> dict:
        import requests

        for attempt in range(3):
            r = requests.post(f"{SITE_URL}/api/search-sync", json={"op": op, **body},
                              headers={"x-docsource-key": self.key, "x-docsource-who": self.who}, timeout=300)  # thinking takes a while
            if r.status_code < 500 or attempt == 2:
                break
            time.sleep(5 * (attempt + 1))
        if r.status_code != 200:
            raise RuntimeError(f"search-sync {op} answered {r.status_code}: {r.text[:200]}")
        return r.json()

    def close(self) -> None:
        self.store.delete(f"auth/modal-rules/{self.key}.json")


# ---------- what the site calls ----------

@app.function(image=light_image, secrets=[r2_secret], scaledown_window=120)
@modal.asgi_app()
def web():
    api = FastAPI()
    store = R2()

    def proven(key: str) -> None:
        """The site wrote this key to R2 in the last 10 minutes: use it up."""
        if not re.fullmatch(r"[a-f0-9]{64}", key or ""):
            raise HTTPException(403, "forbidden")
        path = f"auth/modal-call/{key}.json"
        age = store.age(path)
        if age is None or age > 600:
            raise HTTPException(403, "forbidden")
        store.delete(path)

    @api.post("/plan")
    async def plan(request: Request):
        body = await request.json()
        proven(body.get("key"))
        if not isinstance(body.get("messages"), list) or not isinstance(body.get("schema"), dict):
            raise HTTPException(400, "send messages and schema")
        call = Brain().plan.spawn(body["messages"], body["schema"])
        return {"call": call.object_id}

    @api.post("/warm")
    async def warm(request: Request):
        body = await request.json()
        proven(body.get("key"))
        Brain().ping.spawn()
        return {"ok": True}

    @api.get("/version")
    async def version():
        return {"version": VERSION}

    @api.get("/result")
    async def result(call: str):
        if not re.fullmatch(r"fc-[A-Za-z0-9]{10,40}", call or ""):
            raise HTTPException(400, "unknown call")
        try:
            text = await modal.FunctionCall.from_id(call).get.aio(timeout=0)
        except modal.exception.FunctionTimeoutError as e:
            return {"done": True, "error": f"the plan took too long ({str(e)[:120]})"}
        except TimeoutError:
            return {"done": False}
        except Exception as e:
            return {"done": True, "error": f"{type(e).__name__}: {str(e)[:200]}"}
        return {"done": True, "text": text}

    return api


# ---------- rules, after each sync ----------

@app.cls(image=light_image, secrets=[r2_secret], timeout=3600, max_containers=1)
class Rules:
    """Everyone has containers of their own (Modal gives each `who` a pool): one person's rules never wait for
    another's, and two runs of the same person's never overlap."""

    who: str = modal.parameter(default="")

    @modal.method()
    def run(self) -> dict:
        from pipeline import rules as logic

        root, store = R2(), R2(self.who)
        # Tidy one-time keys the site left (a call that never reached here)
        for key in root.keys("auth/modal-call/"):
            if (root.age(key) or 0) > 3600:
                root.delete(key)
        if not [r for r in (store.get_json("data/rules.json", None) or {}).get("rules") or [] if r.get("enabled")]:
            return {"rules": 0}
        index = store.get_json("data/index.json", None) or {}
        items = {it["id"]: it for it in index.get("items") or []}
        todo = logic.work(store, items)
        if not todo["pairs"] and not todo["backfill"]:
            return {"waiting": True}
        site = Site(root, self.who)
        try:
            return logic.run(store, items, site, check=lambda convs: Brain().check.remote(convs),
                             deadline=time.time() + 50 * 60)
        finally:
            site.close()


# ---------- the hourly sync ----------

@app.function(image=light_image, secrets=[r2_secret], schedule=modal.Cron("47 * * * *"))
def clock() -> None:
    from pipeline.store import others

    store = R2()
    for who in ["", *others(store)]:
        if not ((store.get_json(f"auth/cloud/{who}.json", None) or {}).get("modal") or {}).get("live"):  # theirs has a clock of its own
            hour.spawn(who)  # side by side


@app.function(image=light_image, secrets=[r2_secret], timeout=1500)
def hour(who: str) -> dict:
    """One person's: the site starts their sync (lib/github.js), unless one is running or has just finished."""
    site = Site(R2(), who)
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
def main(test: bool = False):
    """modal run cloud/brain.py --test: one plan and two checks, to see the GPU side works."""
    schema = {"type": "object", "properties": {"parts": {"type": "array", "items": {"type": "string"}},
                                                "bin": {"type": "boolean"}}, "required": ["parts", "bin"]}
    started = time.time()
    print(Brain().plan.remote([{"role": "user", "content": "Post: a waterfall in Kerala. They said: remove this post. "
                                                           "List each thing they asked for in parts, and set bin."}], schema))
    print(Brain().check.remote([
        [{"role": "user", "content": "Rule: posts about places to travel to. Post: Athirappilly waterfall trek. Same kind? yes, no or unsure"}],
        [{"role": "user", "content": "Rule: posts about places to travel to. Post: a Python tutorial. Same kind? yes, no or unsure"}],
    ]))
    print(f"took {time.time() - started:.0f}s including the GPU start")
