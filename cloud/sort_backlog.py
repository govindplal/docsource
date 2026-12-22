"""Sort the AI backlog on a Modal GPU, caption first.

Step 1: Gemma 4 reads each post's words. When they make it clear what the post is, that's the
answer, with its category and whether it's useful at all (comedy, dance and memes aren't).
Step 2: only for the rest, it also looks at frames or pictures and Whisper listens to the video.

Results go to R2 at ai/<id>.json, the same place the "Sort on this computer" page uses, and the
next sync merges them. Nothing already sorted is lost: posts the laptop sorted keep their own
choices and only get a category added, and a result already waiting in ai/ is never overwritten.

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

from pipeline import sorting

APP_NAME = "docsource-ai"
VISION_MODEL = "google/gemma-4-26B-A4B-it"
SPEECH_MODEL = "openai/whisper-large-v3-turbo"
MODEL_LABEL = VISION_MODEL.split("/")[-1]

MAX_IMAGES = 4           # pictures or frames per post
MAX_SIDE = 896           # pixels, longest side of each picture
MAX_AUDIO_SECONDS = 600  # longer videos: only the first ten minutes are transcribed
CHUNK = 64               # posts per GPU batch when looking and listening
TEXT_CHUNK = 256         # posts per GPU batch when reading captions
TEXT_FIELDS = ("title", "summary", "category", "useful", "place", "links", "tags", "kind")


# ---------- choosing posts (tested in tests/test_cloud_backlog.py) ----------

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


def select_posts(items: list[dict], waiting: set[str], limit: int = 0, newest_first: bool = False) -> dict[str, list[dict]]:
    """What to do with each post:
    sort: waiting for AI and has media (oldest first, so the laptop page, newest first, rarely meets it)
    text: text-only posts with no category yet: words only, nothing else changes
    add: already sorted (on the laptop, say) but no category yet: category added, its choices kept"""
    ok = [it for it in items if it.get("status") == "ok" and it.get("id") not in waiting]
    sort = [it for it in ok if it.get("needs_ai") and media_of(it)]
    text = [it for it in ok if not media_of(it) and not (it.get("ai") or {}).get("category")]
    add = [it for it in ok if not it.get("needs_ai") and media_of(it) and (it.get("ai") or {}).get("display")
           and not it["ai"].get("category")]
    for group in (sort, text, add):
        group.sort(key=lambda it: it.get("saved_at") or 0, reverse=newest_first)
    if limit:
        sort, text, add = sort[:limit], text[:max(1, limit // 4)], add[:max(1, limit // 4)]
    return {"sort": sort, "text": text, "add": add}


# ---------- pictures, frames and sound ----------

def _run(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, timeout=300)


def _duration(path: Path) -> float:
    r = _run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)])
    try:
        return float(r.stdout.decode().strip() or 0)
    except ValueError:
        return 0.0


_FIT = f"scale='if(gt(iw,ih),min({MAX_SIDE},iw),-2)':'if(gt(iw,ih),-2,min({MAX_SIDE},ih))'"


def jpeg_b64(src: Path, at: float | None = None) -> str | None:
    """One picture, or one video frame at `at` seconds, as a small JPEG in base64."""
    args = ["ffmpeg", "-v", "error"] + (["-ss", f"{at:.2f}"] if at is not None else [])
    args += ["-i", str(src), "-frames:v", "1", "-vf", _FIT, "-q:v", "4", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"]
    r = _run(args)
    return base64.b64encode(r.stdout).decode("ascii") if r.returncode == 0 and len(r.stdout) > 500 else None


def video_frames(src: Path, count: int) -> list[str]:
    duration = _duration(src)
    if duration < 2:
        count = 1
    frames = [jpeg_b64(src, duration * (i + 0.5) / count if duration else 0) for i in range(count)]
    return [f for f in frames if f]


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
    return {"item": item, "images": images, "audios": audios, "has_video": bool(videos),
            "frames_only": bool(videos) and len(videos) == len(media), "transcript": ""}


def conversation(prep: dict) -> list[dict]:
    content = [{"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b}"}} for b in prep.get("images") or []]
    content.append({"type": "text", "text": sorting.full_prompt(
        prep["item"], prep.get("transcript") or "", len(prep.get("images") or []),
        prep.get("frames_only", False), prep.get("has_video", False))})
    return [{"role": "user", "content": content}]


def caption_conversation(item: dict, earlier: dict | None = None) -> list[dict]:
    return [{"role": "user", "content": sorting.caption_prompt(item, earlier)}]


def result_key(item_id: str) -> str:
    return "ai/" + item_id.replace(":", "_", 1) + ".json"


def full_result(raw_ai: dict, transcript: str, step: str) -> dict:
    model = MODEL_LABEL + (f" + {SPEECH_MODEL.split('/')[-1]}" if transcript else "")
    return sorting.clean(raw_ai, transcript, model=model, sorted_on="modal", step=step)


def add_result(raw_ai: dict, fields: tuple[str, ...]) -> dict:
    """Fields to add to a post that keeps its own choices."""
    cleaned = sorting.clean(raw_ai, model=MODEL_LABEL, sorted_on="modal", step="caption")
    return {k: cleaned[k] for k in fields}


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
    .add_local_python_source("pipeline")
)

app = modal.App(APP_NAME, image=image)


@app.function(gpu="H100", cpu=12.0, memory=65536, timeout=5 * 3600,
              secrets=[modal.Secret.from_name("docsource-r2")])
def sort_backlog(limit: int = 0, newest_first: bool = False) -> dict:
    from concurrent.futures import ThreadPoolExecutor

    store = R2()
    started = time.time()
    counts = {"sorted": 0, "from_caption": 0, "looked": 0, "categorised": 0, "hidden": 0,
              "kept_existing": 0, "failed": 0}
    status = {"state": "starting", "started_at": int(started), "total": 0, "done": 0, **counts,
              "gpu": "H100", "model": MODEL_LABEL}

    def report(state: str | None = None, **extra) -> None:
        if state:
            status["state"] = state
        status.update(counts, updated_at=int(time.time()), **extra)
        status["done"] = counts["sorted"] + counts["categorised"] + counts["kept_existing"] + counts["failed"]
        store.put_json("data/ai_job.json", status)

    write_pool = ThreadPoolExecutor(16)

    def save(item_id: str, payload: dict) -> str:
        key = result_key(item_id)
        if store.exists(key):
            return "kept_existing"  # the laptop (or an earlier run) got there first: keep its result
        store.put_json(key, {"id": item_id, **payload, "saved_at": int(time.time() * 1000)})
        return "ok"

    def save_all(pairs: list[tuple[str, dict, str]]) -> None:
        """pairs: (id, payload, how it was sorted: from_caption, looked or categorised)"""
        jobs = [(write_pool.submit(save, i, p), how, p) for i, p, how in pairs]
        for job, how, payload in jobs:
            try:
                if job.result() == "kept_existing":
                    counts["kept_existing"] += 1
                    continue
                counts["categorised" if how == "categorised" else "sorted"] += 1
                if how != "categorised":
                    counts[how] += 1
                if (payload.get("ai") or payload.get("add") or {}).get("useful") is False:
                    counts["hidden"] += 1
            except Exception:
                counts["failed"] += 1

    try:
        index = store.get_json("data/index.json", {}) or {}
        groups = select_posts(index.get("items") or [], pending_ids(store.keys("ai/")), limit, newest_first)
        status["total"] = sum(len(g) for g in groups.values())
        status["groups"] = {k: len(v) for k, v in groups.items()}
        print(f"to sort: {len(groups['sort'])}, text posts to categorise: {len(groups['text'])}, "
              f"already sorted to categorise: {len(groups['add'])}")
        report("loading models")
        if not status["total"]:
            report("done", finished_at=int(time.time()))
            return status

        import torch
        from transformers import pipeline
        from vllm import LLM, SamplingParams
        from vllm.sampling_params import StructuredOutputsParams

        llm = LLM(model=VISION_MODEL, max_model_len=16384, gpu_memory_utilization=0.80,
                  limit_mm_per_prompt={"image": MAX_IMAGES}, mm_processor_kwargs={"max_soft_tokens": 280},
                  enable_prefix_caching=True)
        caption_params = SamplingParams(temperature=0.2, max_tokens=1500,
                                        structured_outputs=StructuredOutputsParams(json=sorting.CAPTION_SCHEMA))
        full_params = SamplingParams(temperature=0.2, max_tokens=1500,
                                     structured_outputs=StructuredOutputsParams(json=sorting.FULL_SCHEMA))
        no_thinking = {"enable_thinking": False}

        def parse(text):
            try:
                return sorting.parse_json(text)
            except Exception:
                return None

        def ask(conversations: list, params) -> list:
            """The whole batch at once; one by one if a post breaks the batch."""
            try:
                outs = llm.chat(conversations, params, use_tqdm=False, chat_template_kwargs=no_thinking)
                return [parse(o.outputs[0].text) for o in outs]
            except Exception as e:
                print(f"batch failed ({type(e).__name__}), trying one by one")
                answers = []
                for conv in conversations:
                    try:
                        outs = llm.chat([conv], params, use_tqdm=False, chat_template_kwargs=no_thinking)
                        answers.append(parse(outs[0].outputs[0].text))
                    except Exception:
                        answers.append(None)
                return answers

        report("sorting")

        # Step 1: words only, for everything
        needs_a_look: list[dict] = []
        reading = [("sort", it) for it in groups["sort"]] + [("text", it) for it in groups["text"]] + \
                  [("add", it) for it in groups["add"]]
        for start in range(0, len(reading), TEXT_CHUNK):
            batch = reading[start:start + TEXT_CHUNK]
            answers = ask([caption_conversation(it, it.get("ai") if what == "add" else None) for what, it in batch],
                          caption_params)
            pairs = []
            for (what, it), ai in zip(batch, answers):
                if what == "sort":
                    if ai and sorting.caption_is_enough(ai, it):
                        pairs.append((it["id"], {"ai": full_result(ai, "", "caption")}, "from_caption"))
                    else:
                        needs_a_look.append(it)
                elif ai is None:
                    counts["failed"] += 1
                else:
                    fields = TEXT_FIELDS if what == "text" else sorting.ADD_FIELDS
                    pairs.append((it["id"], {"add": add_result(ai, fields)}, "categorised"))
            save_all(pairs)
            print(f"read {min(start + TEXT_CHUNK, len(reading))}/{len(reading)}; {len(needs_a_look)} need a look so far")
            report()

        # Step 2: look and listen, only where the words weren't enough
        status["to_look_at"] = len(needs_a_look)
        report()
        if needs_a_look:
            asr = pipeline("automatic-speech-recognition", model=SPEECH_MODEL, dtype=torch.float16, device="cuda:0")
            workdir = Path("/tmp/prep")
            workdir.mkdir(exist_ok=True)
            prep_pool = ThreadPoolExecutor(24)
            futures: list = []

            def queue_up(upto: int) -> None:
                while len(futures) < min(upto, len(needs_a_look)):
                    futures.append(prep_pool.submit(prepare, needs_a_look[len(futures)], store.fetch, workdir))

            for start in range(0, len(needs_a_look), CHUNK):
                queue_up(start + 3 * CHUNK)
                batch = [f.result() for f in futures[start:start + CHUNK]]
                for done in range(start, min(start + CHUNK, len(futures))):
                    futures[done] = None  # free memory as we go
                ready = [b for b in batch if not b.get("error")]
                counts["failed"] += len(batch) - len(ready)

                clips = [(b, a) for b in ready for a in b["audios"]]
                if clips:
                    heard = asr([{"raw": a, "sampling_rate": 16000} for _, a in clips], batch_size=16,
                                chunk_length_s=30, ignore_warning=True, generate_kwargs={"task": "transcribe"})
                    for (b, _), out in zip(clips, heard):
                        said = (out.get("text") or "").strip()
                        if sorting.meaningful(said):
                            b["transcript"] = (b["transcript"] + "\n\n" + said).strip()
                for b in ready:
                    b["audios"] = []

                answers = ask([conversation(b) for b in ready], full_params)
                pairs = []
                for b, ai in zip(ready, answers):
                    if ai is None:
                        counts["failed"] += 1
                    else:
                        pairs.append((b["item"]["id"], {"ai": full_result(ai, b["transcript"], "media")}, "looked"))
                save_all(pairs)
                print(f"looked at {min(start + CHUNK, len(needs_a_look))}/{len(needs_a_look)} "
                      f"after {(time.time() - started) / 60:.0f} min")
                report()

        report("done", finished_at=int(time.time()))
        print(json.dumps(status))
        return status
    except Exception as e:
        report("failed", error=f"{type(e).__name__}: {str(e)[:300]}")
        raise


# ---------- what's said, with times, for search ----------

def videos_to_transcribe(items: list[dict], site: dict, done: set[str], limit: int = 0) -> list[dict]:
    """Library posts (not hidden, not deleted) with a video and no segments in search/segments/ yet,
    newest first. Tested in tests/test_search.py."""
    from pipeline import search

    todo = [it for it in items
            if it.get("status") == "ok" and it.get("id") not in site["deleted"] and search.is_visible(it, site)
            and any(m.get("type") == "video" for _, m in search.media_list(it))
            and search.segments_key(it["id"]) not in done]
    todo.sort(key=lambda it: it.get("saved_at") or 0, reverse=True)
    return todo[:limit] if limit else todo


def segments_from(chunks: list[dict]) -> list[list]:
    """The pipeline's timestamped chunks as [[start, end, text], ...]."""
    out = []
    for c in chunks or []:
        text = (c.get("text") or "").strip()
        start, end = (c.get("timestamp") or (None, None))[:2]
        if text and start is not None:
            out.append([round(float(start), 1), round(float(end if end is not None else start), 1), text])
    return out


@app.function(gpu="H100", cpu=12.0, memory=65536, timeout=4 * 3600,
              secrets=[modal.Secret.from_name("docsource-r2")])
def transcribe_backlog(limit: int = 0) -> dict:
    """Whisper with timestamps for every library video that has none yet, so search can say the second
    something is said at. Writes search/segments/<id>.json; the sync's search step picks them up."""
    from concurrent.futures import ThreadPoolExecutor

    from pipeline import search

    store = R2()
    started = time.time()
    status = {"state": "starting", "job": "transcribe", "started_at": int(started), "total": 0, "done": 0,
              "with_speech": 0, "failed": 0, "gpu": "H100", "model": SPEECH_MODEL.split("/")[-1]}

    def report(state: str | None = None, **extra) -> None:
        if state:
            status["state"] = state
        status.update(updated_at=int(time.time()), **extra)
        store.put_json("data/search_job.json", status)

    try:
        index = store.get_json("data/index.json", {}) or {}
        posts = videos_to_transcribe(index.get("items") or [], search.site_state(store),
                                     set(store.keys("search/segments/")), limit)
        status["total"] = len(posts)
        print(f"library posts with video to transcribe: {len(posts)}")
        report("loading model")
        if not posts:
            report("done", finished_at=int(time.time()))
            return status

        import torch
        from transformers import pipeline

        asr = pipeline("automatic-speech-recognition", model=SPEECH_MODEL, dtype=torch.float16, device="cuda:0")
        workdir = Path("/tmp/listen")
        workdir.mkdir(exist_ok=True)

        def sounds(item: dict) -> dict:
            """Each video's soundtrack (or None when silent), by its name in the post."""
            folder = Path(tempfile.mkdtemp(dir=workdir))
            out: dict = {}
            try:
                for name, m in search.media_list(item):
                    if m.get("type") != "video":
                        continue
                    local = folder / f"{name}.mp4"
                    try:
                        store.fetch(m["key"], local)
                        out[name] = audio_16k(local)
                    except Exception:
                        out[name] = None
                    local.unlink(missing_ok=True)
            finally:
                shutil.rmtree(folder, ignore_errors=True)
            return out

        report("transcribing")
        prep = ThreadPoolExecutor(24)
        writes = ThreadPoolExecutor(16)
        futures = [prep.submit(sounds, it) for it in posts[:3 * CHUNK]]
        for start in range(0, len(posts), CHUNK):
            futures += [prep.submit(sounds, it) for it in posts[len(futures):start + 3 * CHUNK]]
            batch = list(zip(posts[start:start + CHUNK], [f.result() for f in futures[start:start + CHUNK]]))
            for k in range(start, min(start + CHUNK, len(futures))):
                futures[k] = None
            clips = [(it["id"], name, a) for it, by_name in batch for name, a in by_name.items() if a is not None]
            heard: dict = {}
            if clips:
                try:
                    outs = asr([{"raw": a, "sampling_rate": 16000} for _, _, a in clips], batch_size=24,
                               chunk_length_s=30, return_timestamps=True, ignore_warning=True,
                               generate_kwargs={"task": "transcribe"})
                except Exception as e:
                    print(f"batch failed ({type(e).__name__}: {str(e)[:120]}), one by one")
                    outs = []
                    for _, _, a in clips:
                        try:
                            outs.append(asr({"raw": a, "sampling_rate": 16000}, chunk_length_s=30, return_timestamps=True,
                                            generate_kwargs={"task": "transcribe"}))
                        except Exception:
                            outs.append(None)
                for (item_id, name, _), out in zip(clips, outs):
                    if out is None:
                        heard.setdefault(item_id, {})[name] = None
                        continue
                    text = (out.get("text") or "").strip()
                    heard.setdefault(item_id, {})[name] = segments_from(out.get("chunks")) if sorting.meaningful(text) else []
            jobs = []
            for it, by_name in batch:
                said = {name: (heard.get(it["id"], {}).get(name, []) if a is not None else []) for name, a in by_name.items()}
                if any(v is None for v in said.values()):
                    status["failed"] += 1
                    continue
                if any(said.values()):
                    status["with_speech"] += 1
                jobs.append(writes.submit(store.put_json, search.segments_key(it["id"]),
                                          {"id": it["id"], "model": SPEECH_MODEL.split("/")[-1], "media": said,
                                           "at": int(time.time())}))
            for j in jobs:
                j.result()
            status["done"] = min(start + CHUNK, len(posts))
            print(f"transcribed {status['done']}/{len(posts)} after {(time.time() - started) / 60:.0f} min")
            report()
        report("done", finished_at=int(time.time()))
        print(json.dumps(status))
        return status
    except Exception as e:
        report("failed", error=f"{type(e).__name__}: {str(e)[:300]}")
        raise


@app.local_entrypoint()
def main(limit: int = 0, newest_first: bool = False):
    """From a laptop with Modal set up: `modal run cloud/sort_backlog.py --limit 20`"""
    print(sort_backlog.remote(limit=limit, newest_first=newest_first))
