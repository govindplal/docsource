"""What the AI is asked about each post, shared by the sync's Workers AI path and the Modal job.

Sorting happens in two steps:
1. Caption first: the model reads only the post's words. When those make it clear what the post
   is (and, for a post kept as text, already hold the useful information), that's the answer.
2. Otherwise it also gets frames or pictures and what's said in the video.

Every post gets a category, and posts kept only for fun (comedy, dance, memes...) are marked not
useful, so the site hides them. Nothing is deleted.
"""
from __future__ import annotations

import json
import re

PROMPT_VERSION = "sort-3"  # a new one has every post kept on its caption alone read again (cloud/brain.py)

# (label, what belongs there). The label is what the site shows.
CATEGORIES = [
    ("AI and Claude", "AI tools and models, Claude, Claude Code and skills, prompts, agents, automating work with AI"),
    ("Coding and dev tools", "programming, libraries, developer tools, repos, system design"),
    ("Projects to build", "product, app or side-project ideas worth building, startup ideas"),
    ("Design and UI", "UI and UX, websites, typography, graphic design, design inspiration"),
    ("Video editing and motion", "editing techniques, motion graphics, animation, transitions, After Effects, Premiere, CapCut, filming tips"),
    ("Content and social media", "growing on Instagram, X or LinkedIn, content ideas, personal brand"),
    ("Jobs and career", "job openings, job sites, hiring posts, interviews, resumes, freelancing, remote work"),
    ("Business and marketing", "startups, SaaS, sales, marketing, ways to earn"),
    ("Learning and productivity", "courses, study methods, books, habits, productivity tools"),
    ("Money and investing", "personal finance, investing, saving, tax"),
    ("Places to visit", "travel spots, viewpoints, beaches, hidden gems, stays, things to do in a place"),
    ("Food and restaurants", "restaurants, cafés, street food, dishes to try, recipes"),
    ("Health and fitness", "workouts, diet, sleep, health tips"),
    ("Things to buy", "products, gadgets, deals"),
    ("Other useful", "anything else worth keeping"),
    ("Just for fun", "comedy, memes, pranks, dance, music videos and covers, fan edits, celebrities, random viral clips"),
]
CATEGORY_NAMES = [name for name, _ in CATEGORIES]
FUN = "Just for fun"

KINDS = ["tutorial", "tools", "tips", "news", "opinion", "recipe", "travel", "place", "art", "design", "product",
         "humor", "music", "fitness", "quote", "code", "career", "finance", "science", "other"]

_PROPS = {
    "title": {"type": "string"},
    "summary": {"type": "string"},
    "category": {"type": "string", "enum": CATEGORY_NAMES},
    "useful": {"type": "boolean"},
    "display": {"type": "string", "enum": ["media", "content"]},
    "reason": {"type": "string"},
    "content": {"type": "string"},
    "on_screen_text": {"type": "string"},
    "place": {"type": "string"},
    "links": {"type": "array", "items": {"type": "string"}},
    "tags": {"type": "array", "items": {"type": "string"}},
    "kind": {"type": "string", "enum": KINDS},
}


def _schema(props: dict) -> dict:
    return {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}


FULL_SCHEMA = _schema(_PROPS)
CAPTION_SCHEMA = _schema({"sure": {"type": "boolean"}, **{k: v for k, v in _PROPS.items() if k != "on_screen_text"}})

_CATEGORY_LINES = "\n".join(f"- {name}: {what}" for name, what in CATEGORIES)

RUBRIC = f"""You sort posts someone saved on X and Instagram into their personal library of useful things.

category: the one that fits best:
{_CATEGORY_LINES}

useful: false for posts kept only for fun with nothing to use or act on later: comedy, memes, pranks, dance,
music videos and covers, fan edits, celebrity clips, random viral clips, empty motivation. Those go in "{FUN}".
true for anything they could learn from, use or act on later: knowledge, tools, tips, ideas, jobs, inspiration
for their own design or video work, places to visit, food and restaurants to try with friends, things to buy.

display: would they lose anything by reading a text version instead of seeing the post?
"content" (keep as text) when the value is the information: someone talking to camera with tips or an
explanation; a list of tools, apps, sites, AI models, books or courses; steps, a recipe, code, a prompt;
a screenshot or slide that is mostly words; news, an announcement, a quote, a thread.
"media" (keep the picture or video) when seeing it matters: places, food shots, design or motion
inspiration, a demo you have to watch, fashion, how a product looks, and everything "{FUN}".
When unsure, prefer "content" if the words carry useful information.

Fields:
title: what the post is, specific and plain, under 70 characters, no full stop at the end
summary: one or two sentences
reason: one short sentence on the display choice, in plain language
content: for "content", all the useful information as Markdown: every tool, step, name, number, price and
link, as lists or numbered steps, complete but without filler like "In this video". For "media", two or
three sentences on what's shown plus specifics like place names, dishes, products or credits
on_screen_text: the text visible in the pictures, in order, without repeats; empty if none
place: for places and food, the place's name and area or city, as exactly as the post says; else empty
links: URLs, @handles, websites, apps, tools, books and places named in the post
tags: 2 to 6 short lowercase topic tags
kind: the one word that fits best
Write title, summary, reason and content in English, even when the post isn't.
Answer with JSON only."""

CAPTION_NOTE = """This time you only have the post's words, not its pictures or sound. on_screen_text isn't asked.
sure: would someone who read only these words miss nothing by never opening the pictures or video?
true only when the words alone make clear what the post is, its category and whether it's useful, and already
hold all its useful information: every item, step, name and number it promises is written out.
false when the words point to something they don't give ("swipe", "watch till the end", "12 rules" without the
12 rules, "here's how" without the how), when the useful part is probably spoken or shown on screen, when a
place, dish, product or tool isn't named, or when the words say little (emojis, hashtags, a slogan, a
tag-a-friend line). When you can't tell, false."""


def post_words(item: dict) -> str:
    doc = item.get("doc")
    if doc:  # a document of their own: the same categories, no caption or author
        where = {"nt": "Notion", "gd": "Google Drive", "up": "an uploaded file", "nb": "a note"}.get(item.get("platform"), "a file")
        return "\n".join([f"This one isn't a post but a document they keep ({doc.get('type')}, from {where})"
                          + (f", in {doc['path']}" if doc.get("path") else ""),
                          f"Its title: {doc.get('title')}", "It is always useful. Its words:", "<<<",
                          (item.get("_words") or item.get("text") or "")[:6000], ">>>"])
    platform = "X" if item.get("platform") == "x" else "Instagram"
    handle = (item.get("author") or {}).get("handle")
    lines = [f"Post by {'@' + handle if handle else 'someone'} on {platform}", "Caption:", "<<<",
             (item.get("text") or "(no caption)")[:6000], ">>>"]
    quote = item.get("quote")
    if quote:
        qh = (quote.get("author") or {}).get("handle") or "someone"
        lines += [f"It quotes @{qh}:", "<<<", (quote.get("text") or "")[:3000], ">>>"]
    article = item.get("article")
    if article:
        lines += [f"Linked article: {article.get('title') or ''}", (article.get("text") or "")[:4000]]
    return "\n".join(lines)


def media_kinds(item: dict) -> str:
    media = [m for m in (item.get("media") or []) + ((item.get("quote") or {}).get("media") or []) if m.get("key")]
    videos = sum(1 for m in media if m.get("type") == "video")
    images = len(media) - videos
    bits = ([f"{videos} video{'s' if videos > 1 else ''}"] if videos else []) + \
           ([f"{images} picture{'s' if images > 1 else ''}"] if images else [])
    return f"The post has {' and '.join(bits)}." if bits else "The post is text only."


def caption_prompt(item: dict, earlier: dict | None = None) -> str:
    """Step 1. `earlier` is an AI result the post already has (from the laptop, say), used as extra context."""
    parts = [RUBRIC, "", CAPTION_NOTE, "", post_words(item), media_kinds(item)]
    if earlier:
        known = {k: earlier.get(k) for k in ("title", "summary", "content", "transcript", "on_screen_text") if earlier.get(k)}
        if known:
            parts += ["What's already known about it from its video or pictures:", json.dumps(known, ensure_ascii=False)[:8000]]
    return "\n".join(parts)


def full_prompt(item: dict, transcript: str, pictures: int, frames_only: bool, has_video: bool) -> str:
    """Step 2: the words plus what's said and the attached pictures or frames."""
    parts = [RUBRIC, "", post_words(item)]
    if transcript:
        parts += ["What's said in the video:", "<<<", transcript[:12000], ">>>"]
    elif has_video:
        parts += ["Nobody speaks in the video"]
    if pictures:
        parts += [f"Attached: {pictures} {'frames from the video, in order' if frames_only else 'pictures from the post'}"]
    return "\n".join(parts)


def meaningful(text: str) -> bool:
    """Whisper fills music and silence with "you", "Thank you" or "[Music]": that isn't speech."""
    rest = re.sub(r"\[[^\]]*\]|\([^)]*\)|[♪♫]", " ", (text or "").lower())
    rest = re.sub(r"\b(music|you|thank you|thanks for watching|applause|laughter|so|okay|oh)\b", " ", rest)
    return len(re.findall(r"[^\W\d_]+", rest)) >= 3


_LOOP = re.compile(r"(.{2,60}?)\1{3,}", re.S)  # the same thing four times in a row


def spoken(text: str) -> str:
    """What was said, without the loops Whisper falls into when it can't follow (Malayalam, often). Nothing when
    that was a good part of it: the rest is no better then, or when it isn't speech at all."""
    text = (text or "").strip()
    kept = _LOOP.sub(r"\1", text)
    return kept if meaningful(kept) and len(kept) > 0.7 * len(text) else ""


def spoken_segments(segments: list) -> list:
    """The same for [[start, end, text], …]."""
    if not spoken(" ".join(s[2] for s in segments)):
        return []
    return [[a, b, t] for a, b, t in ((a, b, _LOOP.sub(r"\1", t)) for a, b, t in segments) if t.strip()]


def parse_json(raw: str) -> dict:
    text = (raw or "").strip()
    fenced = re.match(r"^```(?:json)?\s*(.*?)\s*```$", text, re.S)
    if fenced:
        text = fenced.group(1)
    start, end = text.find("{"), text.rfind("}")
    return json.loads(text[start:end + 1] if start >= 0 and end > start else text)


def _text(v) -> str:
    return v.strip() if isinstance(v, str) else ""


def clean(ai: dict, transcript: str = "", model: str = "", sorted_on: str = "", step: str = "") -> dict:
    """A model's answer, tidied into the fields the library uses."""
    category = ai.get("category") if ai.get("category") in CATEGORY_NAMES else "Other useful"
    useful = bool(ai.get("useful", True)) and category != FUN
    if category == FUN:
        useful = False
    return {
        "display": "content" if ai.get("display") == "content" else "media",
        "category": category,
        "useful": useful,
        "reason": _text(ai.get("reason")),
        "title": _text(ai.get("title")).rstrip(".")[:120],
        "summary": _text(ai.get("summary")),
        "content": _text(ai.get("content")),
        "transcript": transcript or "",
        "on_screen_text": _text(ai.get("on_screen_text")),
        "place": _text(ai.get("place")),
        "links": [l for l in dict.fromkeys(_text(v) for v in (ai.get("links") or [])) if l][:20],
        "tags": [t for t in dict.fromkeys(_text(v).lower() for v in (ai.get("tags") or [])) if t][:6],
        "kind": ai.get("kind") if ai.get("kind") in KINDS else "other",
        "model": model,
        "sorted_on": sorted_on,
        "step": step,  # "caption" when the words were enough, "media" when it looked and listened
        "prompt": PROMPT_VERSION,
    }


def caption_is_enough(ai: dict, item: dict) -> bool:
    """Trust step 1 when the model is sure and there's nothing it would gain by looking:
    not useful posts, posts kept as media (we show the media anyway), and text posts whose words
    already hold the information. A place with no name given needs a look."""
    if not ai.get("sure"):
        return False
    category = ai.get("category")
    if category in ("Places to visit", "Food and restaurants") and not _text(ai.get("place")):
        return False
    return True


def read_again(item: dict) -> str:
    """For a post sorted before this version of the question: "caption" when only its caption was read, "media"
    when it has more pictures than were looked at then (4), or what was heard isn't speech. Else nothing."""
    ai = item.get("ai") or {}
    if ai.get("prompt") == PROMPT_VERSION:
        return ""
    if ai.get("step") == "caption":
        return "caption"
    media = [m for m in item.get("media") or [] if m.get("key")]
    many = len(media) > 1 and sum(2 if m.get("type") == "video" else 1 for m in media) > 4
    return "media" if many or ai.get("transcript") and not spoken(ai["transcript"]) else ""


# Fields an already-sorted post (from the laptop page) gets added, without changing its own choices
ADD_FIELDS = ("category", "useful", "place", "tags", "kind")
