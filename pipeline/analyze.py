"""The AI looks at each post and decides: show the media, or just its content as text.

It also pulls out the spoken words, on-screen text, links and tags, so every post is
searchable whichever way it's shown.

It runs on Cloudflare Workers AI: Whisper for speech, Gemma 4 for pictures and the decision. Posts
sorted by the "Sort on this computer" page arrive separately and are merged by run.py.
"""
from __future__ import annotations

import base64
import json
import time
from pathlib import Path

import requests

from . import config, sorting, media as mediautil

class RateLimited(Exception):
    pass


_paused_until = [0.0]
PAUSE_SECONDS = 120


_exhausted = [False]


def backend() -> str | None:
    if config.CF_AI_TOKEN and config.CF_ACCOUNT_ID:
        return "workers"
    if config.SITE_URL and config.R2_ACCOUNT_ID and config.R2_ACCESS_KEY_ID and not config.LOCAL_STORE:
        return "site"  # Workers AI through the site's binding
    return None


def enabled() -> bool:
    return backend() is not None


def exhausted() -> bool:
    """The daily allowance is used up: nothing more until tomorrow."""
    return _exhausted[0]


def paused() -> bool:
    return _exhausted[0] or time.time() < _paused_until[0]


# ---------- Cloudflare Workers AI ----------
# Caption first (a cheap text-only call), then frames and speech only when the words aren't enough.
# The questions and fields are shared with the Modal job, in sorting.py.

MAX_WA_IMAGES = 4
WA_FRAMES = 4


_site_key: list = [None]


def _site_proof() -> str:
    """A one-run key in R2 that lets the sync use the site's AI endpoint."""
    if _site_key[0] is None:
        import secrets

        from .store import open_store

        store = open_store()
        key = secrets.token_hex(32)
        store.put_json(f"auth/sort-ai/{key}.json", {"created": int(time.time())})
        for old in store.list("auth/sort-ai/"):  # tidy keys left by runs that stopped early, not one that another run is using
            if (store.get_json(old, None) or {}).get("created", 0) < time.time() - 8 * 3600:
                store.delete(old)
        _site_key[0] = (key, store)
    return _site_key[0][0]


def finish() -> None:
    """Remove this run's key, so nothing can use the site's AI endpoint until the next run."""
    if _site_key[0] is not None:
        key, store = _site_key[0]
        try:
            store.delete(f"auth/sort-ai/{key}.json")
        except Exception:
            pass
        _site_key[0] = None


def _wa_run(model: str, payload: dict, timeout: int = 240) -> dict:
    if backend() == "site":
        url = f"{config.SITE_URL}/api/sort-ai"
        headers = {"x-docsource-key": _site_proof()}
        payload = {"model": "speech" if model == config.CF_SPEECH_MODEL else "vision", "input": payload}
    else:
        url = f"https://api.cloudflare.com/client/v4/accounts/{config.CF_ACCOUNT_ID}/ai/run/{model}"
        headers = {"Authorization": f"Bearer {config.CF_AI_TOKEN}"}
    delay = 10
    for attempt in range(4):
        if _exhausted[0]:
            raise RateLimited("Workers AI's daily free allowance is used up")
        try:
            r = requests.post(url, headers=headers, json=payload, timeout=timeout)
        except requests.RequestException as e:
            if attempt < 3:
                time.sleep(delay)
                delay *= 2
                continue
            raise RuntimeError(f"Workers AI unreachable: {e}") from None
        try:
            body = r.json()
        except ValueError:
            body = {}
        errors = body.get("errors") or []
        message = "; ".join(str(e.get("message", e)) for e in errors)[:300] or r.text[:300]
        low = message.lower()
        if r.status_code == 429 or any(e.get("code") in (3036, 4006) for e in errors if isinstance(e, dict)):
            if "neuron" in low or "allocation" in low or "daily" in low or "4006" in low:
                # Free plan: 10,000 neurons a day. Leave the rest for tomorrow's runs
                _exhausted[0] = True
                raise RateLimited(f"Workers AI's daily free allowance is used up: {message}")
            if attempt == 0:
                time.sleep(15)
                continue
            _paused_until[0] = time.time() + PAUSE_SECONDS
            raise RateLimited(message)
        if r.status_code >= 500 and attempt < 3:
            time.sleep(delay)
            delay *= 2
            continue
        if not r.ok or not body.get("success", r.ok):
            raise RuntimeError(f"{model.split('/')[-1]} answered {r.status_code}: {message}")
        return body.get("result") or {}
    raise RuntimeError(f"{model.split('/')[-1]} kept failing")


def _b64(path: Path) -> str:
    return base64.b64encode(path.read_bytes()).decode("ascii")


def _transcribe(video: Path, workdir: Path, n: int) -> tuple[str, str, list]:
    """What's said: the text, its language, and Whisper's segments [[start, end, text], ...] for search."""
    track = mediautil.audio(video, workdir / f"speech{n}.mp3", config.MAX_AUDIO_MINUTES * 60)
    if not track:
        return "", "", []
    res = _wa_run(config.CF_SPEECH_MODEL, {"audio": _b64(track), "task": "transcribe", "vad_filter": True})
    text = (res.get("text") or "").strip()
    language = ((res.get("transcription_info") or {}).get("language") or "").strip()
    segments = [[round(float(s.get("start") or 0), 1), round(float(s.get("end") or 0), 1), (s.get("text") or "").strip()]
                for s in (res.get("segments") or []) if isinstance(s, dict) and (s.get("text") or "").strip()]
    if not sorting.meaningful(text):
        segments = []
    elif not segments:
        segments = [[-1, -1, text]]  # said, but without times
    return text, language, segments


def _message_text(res: dict) -> str:
    if isinstance(res.get("response"), str):
        return res["response"]
    if isinstance(res.get("response"), dict):
        return json.dumps(res["response"])
    choice = (res.get("choices") or [{}])[0]
    content = (choice.get("message") or {}).get("content")
    if isinstance(content, list):
        content = "".join(p.get("text", "") for p in content if isinstance(p, dict))
    return content or ""


def _ask_vision(content, schema: dict) -> dict:
    payload = {
        "messages": [{"role": "user", "content": content}],
        "response_format": {"type": "json_schema", "json_schema": {"name": "post", "schema": schema, "strict": True}},
        "max_completion_tokens": 2048,
        "temperature": 0.2,
        # Gemma 4 thinks first by default, which can spend the whole answer on reasoning
        "chat_template_kwargs": {"enable_thinking": False},
    }
    try:
        res = _wa_run(config.CF_VISION_MODEL, payload)
    except RuntimeError as e:
        if "response_format" not in str(e) and "json_schema" not in str(e):
            raise
        payload["response_format"] = {"type": "json_object"}
        res = _wa_run(config.CF_VISION_MODEL, payload)
    try:
        return sorting.parse_json(_message_text(res))
    except json.JSONDecodeError:
        payload["temperature"] = 0
        res = _wa_run(config.CF_VISION_MODEL, payload)
    try:
        return sorting.parse_json(_message_text(res))
    except json.JSONDecodeError:
        choice = (res.get("choices") or [{}])[0] if isinstance(res, dict) else {}
        raise RuntimeError(f"{config.CF_VISION_MODEL.split('/')[-1]} gave no readable answer: "
                           f"keys {sorted(res)[:8] if isinstance(res, dict) else type(res).__name__}, "
                           f"finish {choice.get('finish_reason')!r}, {len(_message_text(res))} characters") from None


def _model_label(transcript: str) -> str:
    names = [config.CF_VISION_MODEL.split("/")[-1]]
    if transcript:
        names.append(config.CF_SPEECH_MODEL.split("/")[-1])
    return " + ".join(names)


def categorise_text(item: dict) -> dict:
    """A text-only post: category, title and tags from its words. Its own text stays as it is."""
    ai = _ask_vision([{"type": "text", "text": sorting.caption_prompt(item)}], sorting.CAPTION_SCHEMA)
    cleaned = sorting.clean(ai, model=_model_label(""), sorted_on="sync", step="caption")
    return {k: cleaned[k] for k in ("title", "summary", "category", "useful", "place", "links", "tags", "kind",
                                    "model", "prompt")}


def analyze(item: dict, files: list[tuple[Path, str]], workdir: Path, always_look: bool = False, only_read: bool = False) -> dict:
    """only_read: just the caption, with "look": whether it's worth looking at too, later."""
    # Step 1: the words alone
    first = _ask_vision([{"type": "text", "text": sorting.caption_prompt(item)}], sorting.CAPTION_SCHEMA)
    enough = sorting.caption_is_enough(first, item)
    if only_read or enough and not always_look:
        read = sorting.clean(first, model=_model_label(""), sorted_on="sync", step="caption")
        return {**read, "look": read["useful"] or not enough} if only_read else read

    # Step 2: look and listen
    videos = [p for p, kind in files if kind == "video"]
    pictures: list[Path] = []
    for i, (path, kind) in enumerate(files):
        if len(pictures) >= MAX_WA_IMAGES:
            break
        if kind == "video":
            count = WA_FRAMES if len(files) == 1 else 2
            pictures += mediautil.frames(path, workdir, count=count, max_side=768, prefix=f"v{i}f")
        else:
            small = mediautil.small_image(path, workdir / f"p{i}.jpg")
            if small:
                pictures.append(small)
    pictures = pictures[:MAX_WA_IMAGES]

    said = []
    timed: dict[str, list] = {}  # video name in the post ("0", "q1"…) → segments, kept for search
    for n, video in enumerate(videos[:2]):
        text, _language, segments = _transcribe(video, workdir, n)
        timed[video.stem] = segments
        if text and sorting.meaningful(text):
            said.append(text)
    transcript = "\n\n".join(said)

    prompt = sorting.full_prompt(item, transcript, len(pictures), bool(videos) and len(videos) == len(files), bool(videos))
    content = [{"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{_b64(p)}"}} for p in pictures]
    content.append({"type": "text", "text": prompt})
    result = sorting.clean(_ask_vision(content, sorting.FULL_SCHEMA), transcript,
                           model=_model_label(transcript), sorted_on="sync", step="media")
    if timed and len(videos) <= 2:
        result["_segments"] = timed  # run.py files these under search/segments/ and drops them from the post
    return result
