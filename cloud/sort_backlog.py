"""Sort the AI backlog on a Modal GPU.

Whisper listens to each video, Gemma 4 looks at the pictures or frames and decides whether the
post is kept as media or as text. Results go to R2 at ai/<id>.json, the same place the
"Sort on this computer" page uses, and the next sync merges them into the library.

Nothing already sorted is lost: posts the library already has AI for are skipped, and a result
already waiting in ai/ (from the laptop, say) is never overwritten.

Start it from GitHub: Actions → "AI backlog (Modal)" → Run workflow. Progress shows on the site.
"""
from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

import modal

APP_NAME = "docsource-ai"
VISION_MODEL = "google/gemma-4-26B-A4B-it"
SPEECH_MODEL = "openai/whisper-large-v3-turbo"
PROMPT_VERSION = "modal-1"

MAX_IMAGES = 4          # pictures or frames per post
MAX_SIDE = 896          # pixels, longest side of each picture
MAX_AUDIO_SECONDS = 600 # longer videos: only the first ten minutes are transcribed
CHUNK = 64              # posts per GPU batch

KINDS = ["tutorial", "tools", "tips", "news", "opinion", "recipe", "travel", "place", "art",
         "design", "product", "humor", "music", "fitness", "quote", "code", "career", "finance", "science", "other"]

SCHEMA = {
    "type": "object",
    "properties": {
        "title": {"type": "string"},
        "summary": {"type": "string"},
        "display": {"type": "string", "enum": ["media", "content"]},
        "reason": {"type": "string"},
        "content": {"type": "string"},
        "on_screen_text": {"type": "string"},
        "links": {"type": "array", "items": {"type": "string"}},
        "tags": {"type": "array", "items": {"type": "string"}},
        "kind": {"type": "string", "enum": KINDS},
    },
    "required": ["title", "summary", "display", "reason", "content", "on_screen_text", "links", "tags", "kind"],
    "additionalProperties": False,
}

INSTRUCTIONS = """You sort posts someone saved on X and Instagram into their personal library.
You get the post's caption, what's said in it if it's a video, and its pictures or video frames.

The key question: would this person lose anything by reading a text version instead of seeing the post?
Choose display "content" (keep as text) when the value is the information:
- someone talking to camera with tips, advice or an explanation
- a recommendation or list: tools, apps, websites, AI models, books, films, courses, places to visit
- steps, a recipe, a how-to, code, a prompt
- a screenshot, slide or infographic that is mostly words
- news, an announcement, a quote, a thread of thoughts
Choose display "media" (keep the picture or video) only when seeing it matters:
- scenery, travel, food shots, art, design or UI inspiration, fashion, how a product looks
- a demo or motion you have to watch, humour, music, dance, a performance, animals, a story told on camera
When unsure, prefer "content" if the caption or speech carries useful information.

Fields:
title: what the post is, specific and plain, under 70 characters, no full stop at the end
summary: one or two sentences
display: "content" or "media", from the question above
reason: one short sentence on why, in plain language
content: for "content", all the useful information as Markdown: every tool, step, name, number, price and link, as lists or numbered steps, complete but without filler such as "In this video". For "media", two or three sentences on what's shown plus useful specifics like place names, products or credits
on_screen_text: the text visible in the pictures, in order, without repeats; empty if none
links: URLs, @handles, websites, apps, tools, books and places named in the post
tags: 2 to 6 short lowercase topic tags
kind: the one word that fits best
If the post isn't in English, still write title, summary, content and reason in English.
Answer with JSON only."""


# ---------- pieces that don't need the GPU (tested in tests/test_cloud_backlog.py) ----------

def media_of(item: dict) -> list[dict]:
    quote = item.get("quote") or {}
    return [m for m in (item.get("media") or []) + (quote.get("media") or []) if m.get("key")]


def pending_ids(keys: list[str]) -> set[str]:
    """Ids with a result already waiting in ai/ (ai/x_123.json → x:123)."""
    ids = set()
    for key in keys:
        m = re.match(r"^ai/(x|ig)_(.+)\.json$", key)
        if m:
            ids.add(f"{m.group(1)}:{m.group(2)}")
    return ids


def select_posts(items: list[dict], waiting: set[str], limit: int = 0, newest_first: bool = False) -> list[dict]:
    """Posts still waiting for AI, minus any with a result already waiting. Oldest first by
    default, so the laptop page (newest first) and this job rarely meet."""
    todo = [it for it in items
            if it.get("status") == "ok" and it.get("needs_ai") and media_of(it) and it["id"] not in waiting]
    todo.sort(key=lambda it: it.get("saved_at") or 0, reverse=newest_first)
    return todo[:limit] if limit else todo


def _run(args: list[str], **kw) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, timeout=300, **kw)


def _duration(path: Path) -> float:
    r = _run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)])
    try:
        return float(r.stdout.decode().strip() or 0)
    except ValueError:
        return 0.0


_FIT = (f"scale='if(gt(iw,ih),min({MAX_SIDE},iw),-2)':'if(gt(iw,ih),-2,min({MAX_SIDE},ih))'")


def jpeg_b64(src: Path, at: float | None = None) -> str | None:
    """One picture, or one video frame at `at` seconds, as a small JPEG in base64."""
    args = ["ffmpeg", "-v", "error"]
    if at is not None:
        args += ["-ss", f"{at:.2f}"]
    args += ["-i", str(src), "-frames:v", "1", "-vf", _FIT, "-q:v", "4", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"]
    r = _run(args)
    return base64.b64encode(r.stdout).decode("ascii") if r.returncode == 0 and len(r.stdout) > 500 else None


def video_frames(src: Path, count: int) -> list[str]:
    duration = _duration(src)
    if duration < 2:
        count = 1
    frames = []
    for i in range(count):
        at = duration * (i + 0.5) / count if duration else 0
        frame = jpeg_b64(src, at)
        if frame:
            frames.append(frame)
    return frames


def audio_16k(src: Path):
    """The soundtrack as 16 kHz mono float32, or None when there's no sound worth hearing."""
    import numpy as np

    r = _run(["ffmpeg", "-v", "error", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000",
              "-t", str(MAX_AUDIO_SECONDS), "-f", "f32le", "pipe:1"])
    if r.returncode != 0 or len(r.stdout) < 16000 * 4:  # under a second
        return None
    audio = np.frombuffer(r.stdout, dtype=np.float32)
    if float(np.sqrt(np.mean(audio[::16] ** 2))) < 0.003:
        return None
    return audio.copy()


def prepare(item: dict, fetch, workdir: Path) -> dict:
    """Pictures (base64 JPEGs) and soundtracks for one post. `fetch(key, path)` downloads from R2."""
    media = media_of(item)
    videos = [m for m in media if m.get("type") == "video"]
    frames_each = MAX_IMAGES if len(media) == 1 and videos else 2
    images: list[str] = []
    audios = []
    folder = Path(tempfile.mkdtemp(dir=workdir))
    try:
        for n, m in enumerate(media):
            is_video = m.get("type") == "video"
            if len(images) >= MAX_IMAGES and (not is_video or len(audios) >= 2):
                continue
            local = folder / f"{n}{Path(m['key']).suffix or '.bin'}"
            try:
                fetch(m["key"], local)
            except Exception:
                continue
            if is_video:
                if len(images) < MAX_IMAGES:
                    frames = video_frames(local, min(frames_each, MAX_IMAGES - len(images)))
                    if not frames and m.get("poster"):
                        poster = folder / f"{n}.poster.jpg"
                        try:
                            fetch(m["poster"], poster)
                            frames = [f for f in [jpeg_b64(poster)] if f]
                        except Exception:
                            frames = []
                    images += frames
                if len(audios) < 2:
                    sound = audio_16k(local)
                    if sound is not None:
                        audios.append(sound)
            elif len(images) < MAX_IMAGES:
                picture = jpeg_b64(local)
                if picture:
                    images.append(picture)
            local.unlink(missing_ok=True)
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    if not images and not audios:
        return {"item": item, "error": "couldn't read any picture or sound"}
    return {
        "item": item,
        "images": images,
        "audios": audios,
        "has_video": bool(videos),
        "frames_only": bool(videos) and len(videos) == len(media),
        "transcript": "",
    }


def meaningful(text: str) -> bool:
    """Whisper fills music and silence with "you", "Thank you" or "[Music]": that isn't speech."""
    rest = re.sub(r"\[[^\]]*\]|\([^)]*\)|[♪♫]", " ", text.lower())
    rest = re.sub(r"\b(music|you|thank you|thanks for watching|applause|laughter|so|okay|oh)\b", " ", rest)
    return len(re.findall(r"[^\W\d_]+", rest)) >= 3


def post_prompt(prep: dict) -> str:
    it = prep["item"]
    platform = "X" if it.get("platform") == "x" else "Instagram"
    handle = (it.get("author") or {}).get("handle")
    text = (it.get("text") or "(no caption)")[:6000]
    parts = [INSTRUCTIONS, "", f"Post by {'@' + handle if handle else 'someone'} on {platform}", "Caption:", "<<<", text, ">>>"]
    quote = it.get("quote")
    if quote:
        qh = (quote.get("author") or {}).get("handle") or "someone"
        parts += [f"It quotes @{qh}:", "<<<", (quote.get("text") or "")[:3000], ">>>"]
    article = it.get("article")
    if article:
        parts += [f"Linked article: {article.get('title') or ''}", (article.get("text") or "")[:4000]]
    if prep.get("transcript"):
        parts += ["What's said in the video:", "<<<", prep["transcript"][:12000], ">>>"]
    elif prep.get("has_video"):
        parts += ["Nobody speaks in the video"]
    n = len(prep.get("images") or [])
    if n:
        what = "frames from the video, in order" if prep.get("frames_only") else "pictures from the post"
        parts += [f"Attached: {n} {what}"]
    return "\n".join(parts)


def conversation(prep: dict) -> list[dict]:
    content = [{"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b}"}} for b in prep.get("images") or []]
    content.append({"type": "text", "text": post_prompt(prep)})
    return [{"role": "user", "content": content}]


def _text(v) -> str:
    return v.strip() if isinstance(v, str) else ""


def clean(raw: str, prep: dict) -> dict:
    text = (raw or "").strip()
    fenced = re.match(r"^```(?:json)?\s*(.*?)\s*```$", text, re.S)
    if fenced:
        text = fenced.group(1)
    start, end = text.find("{"), text.rfind("}")
    ai = json.loads(text[start:end + 1] if start >= 0 and end > start else text)
    links = [l for l in dict.fromkeys(_text(v) for v in (ai.get("links") or [])) if l][:20]
    tags = [t for t in dict.fromkeys(_text(v).lower() for v in (ai.get("tags") or [])) if t][:6]
    transcript = prep.get("transcript") or ""
    return {
        "display": "content" if ai.get("display") == "content" else "media",
        "reason": _text(ai.get("reason")),
        "title": _text(ai.get("title")).rstrip(".")[:120],
        "summary": _text(ai.get("summary")),
        "content": _text(ai.get("content")),
        "transcript": transcript,
        "on_screen_text": _text(ai.get("on_screen_text")),
        "links": links,
        "tags": tags,
        "kind": ai.get("kind") if ai.get("kind") in KINDS else "other",
        "model": VISION_MODEL.split("/")[-1] + (f" + {SPEECH_MODEL.split('/')[-1]}" if transcript else ""),
        "sorted_on": "modal",
        "prompt": PROMPT_VERSION,
    }


def result_key(item_id: str) -> str:
    return "ai/" + item_id.replace(":", "_", 1) + ".json"


# ---------- R2 ----------

class R2:
    def __init__(self):
        import boto3
        from botocore.config import Config

        self.bucket = os.environ.get("R2_BUCKET") or "docsource"
        self.s3 = boto3.client(
            "s3",
            endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
            aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
            aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
            region_name="auto",
            config=Config(max_pool_connections=64, retries={"max_attempts": 6, "mode": "standard"}),
        )

    def get_json(self, key: str, default=None):
        try:
            return json.loads(self.s3.get_object(Bucket=self.bucket, Key=key)["Body"].read())
        except self.s3.exceptions.NoSuchKey:
            return default

    def put_json(self, key: str, data) -> None:
        self.s3.put_object(Bucket=self.bucket, Key=key, Body=json.dumps(data, ensure_ascii=False).encode(),
                           ContentType="application/json")

    def exists(self, key: str) -> bool:
        try:
            self.s3.head_object(Bucket=self.bucket, Key=key)
            return True
        except Exception:
            return False

    def keys(self, prefix: str) -> list[str]:
        out = []
        for page in self.s3.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=prefix):
            out += [o["Key"] for o in page.get("Contents", [])]
        return out

    def fetch(self, key: str, dest: Path) -> None:
        self.s3.download_file(self.bucket, key, str(dest))


# ---------- the Modal job ----------

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .uv_pip_install("vllm==0.35.0", "boto3")
    .env({"VLLM_LOGGING_LEVEL": "WARNING", "TOKENIZERS_PARALLELISM": "false"})
)

app = modal.App(APP_NAME, image=image)


@app.function(gpu="H100", cpu=12.0, memory=65536, timeout=5 * 3600,
              secrets=[modal.Secret.from_name("docsource-r2")])
def sort_backlog(limit: int = 0, newest_first: bool = False) -> dict:
    from concurrent.futures import ThreadPoolExecutor

    store = R2()
    started = time.time()
    counts = {"sorted": 0, "kept_existing": 0, "failed": 0}
    status = {"state": "starting", "started_at": int(started), "total": 0, **counts,
              "gpu": "H100", "model": VISION_MODEL.split("/")[-1]}

    def report(state: str | None = None, **extra) -> None:
        if state:
            status["state"] = state
        status.update(counts, updated_at=int(time.time()), **extra)
        store.put_json("data/ai_job.json", status)

    try:
        index = store.get_json("data/index.json", {}) or {}
        todo = select_posts(index.get("items") or [], pending_ids(store.keys("ai/")), limit, newest_first)
        status["total"] = len(todo)
        report("loading models")
        print(f"{len(todo)} posts to sort")
        if not todo:
            report("done")
            return status

        import torch
        from transformers import pipeline
        from vllm import LLM, SamplingParams
        from vllm.sampling_params import StructuredOutputsParams

        asr = pipeline("automatic-speech-recognition", model=SPEECH_MODEL, dtype=torch.float16, device="cuda:0")
        llm = LLM(model=VISION_MODEL, max_model_len=16384, gpu_memory_utilization=0.80,
                  limit_mm_per_prompt={"image": MAX_IMAGES}, mm_processor_kwargs={"max_soft_tokens": 280},
                  enable_prefix_caching=True)
        params = SamplingParams(temperature=0.2, max_tokens=1500,
                                structured_outputs=StructuredOutputsParams(json=SCHEMA))
        report("sorting")

        workdir = Path("/tmp/prep")
        workdir.mkdir(exist_ok=True)
        prep_pool = ThreadPoolExecutor(24)
        write_pool = ThreadPoolExecutor(16)
        futures: list = []

        def queue_up(upto: int) -> None:
            while len(futures) < min(upto, len(todo)):
                futures.append(prep_pool.submit(prepare, todo[len(futures)], store.fetch, workdir))

        def save(prep: dict, raw: str) -> str:
            ai = clean(raw, prep)
            key = result_key(prep["item"]["id"])
            if store.exists(key):
                return "kept_existing"  # the laptop (or an earlier run) got there first: keep its result
            store.put_json(key, {"id": prep["item"]["id"], "ai": ai, "saved_at": int(time.time() * 1000)})
            return "sorted"

        for start in range(0, len(todo), CHUNK):
            queue_up(start + 3 * CHUNK)
            batch = [f.result() for f in futures[start:start + CHUNK]]
            for done in range(start, min(start + CHUNK, len(futures))):
                futures[done] = None  # free memory as we go
            ready = [b for b in batch if not b.get("error")]
            counts["failed"] += len(batch) - len(ready)

            # Speech, all videos in the batch together
            clips = [(b, a) for b in ready for a in b["audios"]]
            if clips:
                heard = asr([{"raw": a, "sampling_rate": 16000} for _, a in clips], batch_size=16,
                            chunk_length_s=30, ignore_warning=True, generate_kwargs={"task": "transcribe"})
                for (b, _), out in zip(clips, heard):
                    said = (out.get("text") or "").strip()
                    if meaningful(said):
                        b["transcript"] = (b["transcript"] + "\n\n" + said).strip()
            for b in ready:
                b["audios"] = []

            # Pictures and the decision, the whole batch at once; one by one if a post breaks the batch
            try:
                outputs = [o.outputs[0].text for o in llm.chat([conversation(b) for b in ready], params, use_tqdm=False,
                                                                 chat_template_kwargs={"enable_thinking": False})]
            except Exception as e:
                print(f"batch failed ({type(e).__name__}), retrying one by one")
                outputs = []
                for b in ready:
                    try:
                        outputs.append(llm.chat([conversation(b)], params, use_tqdm=False,
                                                chat_template_kwargs={"enable_thinking": False})[0].outputs[0].text)
                    except Exception:
                        outputs.append(None)

            jobs = [write_pool.submit(save, b, raw) for b, raw in zip(ready, outputs) if raw is not None]
            counts["failed"] += sum(1 for raw in outputs if raw is None)
            for job in jobs:
                try:
                    counts[job.result()] += 1
                except Exception:
                    counts["failed"] += 1
            elapsed = time.time() - started
            print(f"{counts['sorted'] + counts['kept_existing'] + counts['failed']}/{len(todo)} "
                  f"({counts['sorted']} sorted, {counts['failed']} failed) after {elapsed / 60:.0f} min")
            report()

        report("done", finished_at=int(time.time()))
        return status
    except Exception as e:
        report("failed", error=f"{type(e).__name__}: {str(e)[:300]}")
        raise


@app.local_entrypoint()
def main(limit: int = 0, newest_first: bool = False):
    """From a laptop with Modal set up: `modal run cloud/sort_backlog.py --limit 20`"""
    print(sort_backlog.remote(limit=limit, newest_first=newest_first))
