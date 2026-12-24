"""The chat in docsource, on Modal: Claude Code, signed in with your own token, for your own library.

- web: what the site calls (functions/api/chat.js). POST /chat streams one answer, a JSON object a line;
  POST /think answers one question for the memory; POST /check tries the token. The site proves itself with a one-time key in R2 (auth/modal-call/), as it does
  for planning (cloud/brain.py). What Claude Code may do is in pipeline/chat.py.
- check: tries the token on a fresh machine, and tells the site whether the chat is ready (config/chat.json).

The token is only in your own Modal account, in a secret named docsource-claude:
  CLAUDE_CODE_OAUTH_TOKEN = what `claude setup-token` printed. It's for your own use of your own Claude plan.

It runs on a small machine without a GPU, which stops 5 minutes after your last message.
Deployed by .github/workflows/chat.yml.
"""

import hashlib
import json
import os
import re
import time

import modal

try:  # only on Modal
    from fastapi import FastAPI, HTTPException, Request
    from fastapi.responses import StreamingResponse
except ImportError:
    FastAPI = HTTPException = Request = StreamingResponse = None

APP_NAME = "docsource-chat"
CLAUDE_CODE = "2.1.358"  # tested with this one
SITE_URL = os.environ.get("SITE_URL", "https://docsource.pages.dev").rstrip("/")
MODEL = os.environ.get("CHAT_MODEL") or "sonnet"

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("curl", "ca-certificates")
    .run_commands("curl -fsSL https://deb.nodesource.com/setup_22.x | bash -", "apt-get install -y nodejs",
                  f"npm install -g @anthropic-ai/claude-code@{CLAUDE_CODE}", "claude --version")
    .uv_pip_install("boto3", "fastapi[standard]")
    .env({"SITE_URL": SITE_URL, "CHAT_MODEL": MODEL})
    .add_local_python_source("pipeline")
)
secrets = [modal.Secret.from_name("docsource-r2"), modal.Secret.from_name("docsource-claude")]
app = modal.App(APP_NAME)


def token() -> str:
    return "".join((os.environ.get("CLAUDE_CODE_OAUTH_TOKEN") or "").split())  # a pasted line break isn't part of it


def mark(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()[:12]


@app.function(image=image, secrets=secrets, timeout=180, scaledown_window=2, max_containers=1)
async def check() -> dict:
    from pipeline import chat
    from pipeline.store import open_store

    store = open_store()
    said = await chat.try_token(token())
    config = store.get_json("config/chat.json", None) or {}
    store.put_json("config/chat.json", {**config, **said, "checked_at": int(time.time())})
    chat.sweep(store)
    return {**said, "mark": mark(token())}


@app.function(image=image, secrets=secrets, cpu=1.0, memory=1536, timeout=900, scaledown_window=300, max_containers=1)  # one, so it knows every answer that's being given (pipeline/chat.py RUNNING)
@modal.concurrent(max_inputs=8)
@modal.asgi_app()
def web():
    from pipeline import chat
    from pipeline.store import open_store

    api = FastAPI()
    store = open_store()

    def proven(key: str) -> None:
        """The site wrote this key to R2 in the last 10 minutes: use it up."""
        if not re.fullmatch(r"[a-f0-9]{64}", key or ""):
            raise HTTPException(403, "forbidden")
        path = f"auth/modal-call/{key}.json"
        try:
            written = store.s3.head_object(Bucket=store.bucket, Key=path)["LastModified"].timestamp()
        except Exception:
            raise HTTPException(403, "forbidden")
        store.delete(path)
        if time.time() - written > 600:
            raise HTTPException(403, "forbidden")

    @api.post("/chat")
    async def talk(request: Request):
        body = await request.json()
        proven(body.get("key"))
        message = str(body.get("message") or "").strip()[: chat.MAX_MESSAGE]
        if not message or not chat.ID.fullmatch(str(body.get("id"))):
            raise HTTPException(400, "send id and message")

        async def lines():
            async for event in chat.turn(store, SITE_URL, body["id"], message, body.get("about"), token(), MODEL, str(body.get("known") or "")):
                yield json.dumps(event, ensure_ascii=False) + "\n"

        return StreamingResponse(lines(), media_type="application/x-ndjson")

    @api.post("/think")
    async def think(request: Request):
        """What the memory works out (lib/memory.js): one question, one answer."""
        body = await request.json()
        proven(body.get("key"))
        said = await chat.ask_once(token(), str(body["system"]), str(body["prompt"]), MODEL, 100)
        if said.get("is_error"):
            raise HTTPException(503, "Claude couldn't answer")
        return {"text": said.get("result") or ""}

    @api.post("/check")
    async def try_it(request: Request):
        proven((await request.json()).get("key"))
        said = await check.remote.aio()
        if said.pop("mark") != mark(token()):  # the token changed since this machine started: the next one will have it
            modal.experimental.stop_fetching_inputs()
        return said

    return api
