"""Gemini looks at each post and decides: show the media, or just its content as text.

It also pulls out the spoken words, on-screen text, links and tags, so every post is
searchable whichever way it's shown.
"""
from __future__ import annotations

import json
import threading
import time
from pathlib import Path

from . import config, media as mediautil

INLINE_LIMIT = 18 * 1024 * 1024
MAX_IMAGES = 10


class RateLimited(Exception):
    pass


PROMPT = """You are sorting posts someone saved on X and Instagram into their personal library.
Look at the attached media and read the post text, then decide how the post should be shown.

display = "media" when the visuals themselves are the point: places, travel, scenery, food,
art or design inspiration, fashion, a product's look, a demo or motion you need to see,
humour, music, a performance, animals. Words would lose what matters.

display = "content" when the value is information that text captures fully: someone talking
through tips or an explanation, a list of tools, apps, sites, books or films, steps, a recipe,
a screenshot or slide of text, a quote, news, an announcement, code. A reader of your
extracted text would lose nothing important by not seeing the media.

Then fill in:
- title: what this post is, specific and plain, under 70 characters, no trailing full stop
- summary: one or two sentences
- content: when display is "content", ALL the useful information as clean Markdown (lists,
  numbered steps, code blocks, links). Be complete: every item, step, name and number. No
  filler such as "In this video". When display is "media", a short description of what is
  shown plus useful specifics (place names, products, credits)
- transcript: the spoken words verbatim, in the original language; empty if no speech
- on_screen_text: text that appears on the images or video, in order, without repeats
- links: URLs, @handles, websites, apps, tools, books and places named in the post
- tags: 2 to 6 short lowercase topic tags
- kind: one word from: tutorial, tools, tips, news, opinion, recipe, travel, place, art,
  design, product, humor, music, fitness, quote, code, career, finance, science, other
- reason: one short sentence on why you chose that display
If the post is not in English, write title, summary and content in English and keep the
transcript in the original language.

Post by {author} on {platform}:
\"\"\"
{text}
\"\"\"
"""

SCHEMA = {
    "type": "object",
    "properties": {
        "display": {"type": "string", "enum": ["media", "content"]},
        "reason": {"type": "string"},
        "title": {"type": "string"},
        "summary": {"type": "string"},
        "content": {"type": "string"},
        "transcript": {"type": "string"},
        "on_screen_text": {"type": "string"},
        "links": {"type": "array", "items": {"type": "string"}},
        "tags": {"type": "array", "items": {"type": "string"}},
        "kind": {"type": "string"},
    },
    "required": ["display", "reason", "title", "summary", "content", "transcript",
                 "on_screen_text", "links", "tags", "kind"],
    "propertyOrdering": ["display", "reason", "title", "summary", "content", "transcript",
                         "on_screen_text", "links", "tags", "kind"],
}

_client = None  # set by tests to point every thread at one client
_local = threading.local()
_paused_until = [0.0]
PAUSE_SECONDS = 120


def enabled() -> bool:
    return bool(config.GEMINI_API_KEY)


def paused() -> bool:
    return time.time() < _paused_until[0]


def _get_client():
    if _client is not None:
        return _client
    if getattr(_local, "client", None) is None:
        from google import genai
        _local.client = genai.Client(api_key=config.GEMINI_API_KEY)
    return _local.client


def _upload(path: Path, mime: str):
    client = _get_client()
    f = client.files.upload(file=str(path), config={"mime_type": mime})
    for _ in range(60):
        if f.state and f.state.name == "ACTIVE":
            return f
        if f.state and f.state.name == "FAILED":
            raise RuntimeError("Gemini could not process the video")
        time.sleep(4)
        f = client.files.get(name=f.name)
    raise RuntimeError("Gemini took too long processing the video")


def _parts(files: list[tuple[Path, str]], workdir: Path) -> list:
    from google.genai import types

    parts, images = [], 0
    for path, kind in files:
        if kind == "video":
            if path.stat().st_size <= INLINE_LIMIT:
                parts.append(types.Part.from_bytes(data=path.read_bytes(), mime_type="video/mp4"))
                continue
            try:
                parts.append(_upload(path, "video/mp4"))
                continue
            except Exception:
                # Fall back to stills from the video
                for frame in mediautil.frames(path, workdir):
                    parts.append(types.Part.from_bytes(data=frame.read_bytes(), mime_type="image/jpeg"))
        elif images < MAX_IMAGES:
            mime = {".png": "image/png", ".webp": "image/webp", ".gif": "image/gif"}.get(
                path.suffix.lower(), "image/jpeg")
            parts.append(types.Part.from_bytes(data=path.read_bytes(), mime_type=mime))
            images += 1
    return parts


def analyze(item: dict, files: list[tuple[Path, str]], workdir: Path) -> dict:
    from google.genai import errors, types

    text = item.get("text") or ""
    if item.get("quote"):
        text += f"\n\n[Quoting @{item['quote']['author'].get('handle')}]: {item['quote'].get('text', '')}"
    if item.get("article"):
        text += f"\n\n[Article] {item['article'].get('title') or ''}\n{item['article'].get('text') or ''}"
    prompt = PROMPT.format(
        author=f"@{item['author'].get('handle')}" if item.get("author") else "unknown",
        platform="X" if item["platform"] == "x" else "Instagram",
        text=text[:20000] or "(no text)",
    )
    contents = _parts(files, workdir) + [prompt]
    cfg = types.GenerateContentConfig(
        response_mime_type="application/json", response_schema=SCHEMA, temperature=0.2,
    )

    if paused():
        raise RateLimited("Gemini is paused after a rate limit")
    delay = 10
    for attempt in range(4):
        try:
            resp = _get_client().models.generate_content(
                model=config.GEMINI_MODEL, contents=contents, config=cfg)
            result = json.loads(resp.text)
            result["model"] = config.GEMINI_MODEL
            return result
        except errors.APIError as e:
            code = getattr(e, "code", None)
            if code == 429:
                if attempt == 0:
                    time.sleep(15)
                    continue
                # Stop everyone asking for a while; skipped posts are analysed later
                _paused_until[0] = time.time() + PAUSE_SECONDS
                raise RateLimited(str(e)[:200]) from None
            if code in (500, 502, 503, 504) and attempt < 3:
                time.sleep(delay)
                delay *= 2
                continue
            raise
        except json.JSONDecodeError:
            if attempt < 2:
                continue
            raise
    raise RateLimited("Gemini kept refusing")
