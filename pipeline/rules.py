"""Rules the AI learned from your instructions on the site, done to new posts by the sync.

A rule (data/rules.json, made by functions/api/act.js when you confirm a plan) says which posts it's
for, by category ("check": "category") or by a sentence the AI checks ("check": "ai"), and what to
do: the same actions you confirmed, run by the site's lib/actions.js through /api/search-sync, so a
rule does exactly what you saw. Only posts fetched after the rule was made are considered, once
each (data/rules_seen.json). What was done shows on the site the next time you visit.
"""
from __future__ import annotations

import json
import time

from . import config


def log(msg: str) -> None:
    print(msg, flush=True)


def snapshot(item: dict) -> dict:
    """What actions need to know about a post."""
    ai = item.get("ai") or {}
    author = item.get("author") or {}
    return {
        "id": item["id"], "platform": item.get("platform"), "url": item.get("url") or "",
        "author": f"@{author['handle']}" if author.get("handle") else author.get("name") or "",
        "title": ai.get("title") or "", "place": ai.get("place") or "", "summary": ai.get("summary") or "",
        "category": ai.get("category") or "", "tags": ai.get("tags") or [],
        "caption": (item.get("text") or "")[:700],
        "media": [{k: m.get(k) for k in ("type", "key", "thumb", "poster") if m.get(k)}
                  for m in item.get("media") or [] if m.get("key")],
    }


CHECK_SCHEMA = {"type": "object", "properties": {"match": {"type": "boolean"}}, "required": ["match"]}


def ask(rule: dict, item: dict, run_ai) -> bool:
    """Does this post fit the rule's description? A short question to the site's Gemma."""
    post = snapshot(item)
    about = "\n".join(p for p in (
        post["title"] and f"Title: {post['title']}", post["category"] and f"Category: {post['category']}",
        post["place"] and f"Place: {post['place']}", post["summary"] and f"Summary: {post['summary']}",
        post["tags"] and "Tags: " + ", ".join(post["tags"]), post["caption"] and f"Caption: {post['caption'][:500]}",
    ) if p)
    res = run_ai(config.CF_VISION_MODEL, {
        "messages": [
            {"role": "system", "content": "You check whether a saved social media post fits a description. "
                                          "Answer with JSON: {\"match\": true} or {\"match\": false}."},
            {"role": "user", "content": f"Description: {rule.get('condition') or ', '.join(rule.get('categories') or [])}\n\n{about}"},
        ],
        "response_format": {"type": "json_schema", "json_schema": {"name": "check", "schema": CHECK_SCHEMA, "strict": True}},
        "max_completion_tokens": 30, "temperature": 0, "chat_template_kwargs": {"enable_thinking": False},
    })
    choice = ((res or {}).get("choices") or [{}])[0].get("message", {}).get("content") or (res or {}).get("response") or "{}"
    try:
        return bool((json.loads(choice) if isinstance(choice, str) else choice).get("match"))
    except (ValueError, AttributeError):
        return False


def fits(rule: dict, item: dict, run_ai) -> bool | None:
    """True or False, or None when it can't be told now (the AI isn't available)."""
    if rule.get("check") == "category" and rule.get("categories"):
        return (item.get("ai") or {}).get("category") in rule["categories"]
    if run_ai is None:
        return None
    return ask(rule, item, run_ai)


def apply(store, items: dict[str, dict], site, run_ai=None, deadline: float | None = None, limit: int = 300) -> dict:
    """Do each rule to the new posts that fit it. `site` is search.Site; `run_ai` the site's Workers AI."""
    rules = [r for r in (store.get_json("data/rules.json", None) or {}).get("rules") or [] if r.get("enabled")]
    counts = {"checked": 0, "done": 0, "failed": 0}
    if not rules:
        return counts
    seen = store.get_json("data/rules_seen.json", None) or {}
    deleted = set((store.get_json("data/deleted.json", None) or {}).get("ids") or [])
    binned = set(((store.get_json("data/bin.json", None) or {}).get("ids") or {}).keys())
    for rule in rules:
        done = set(seen.get(rule["id"]) or [])
        since = (rule.get("created_at") or 0) / 1000
        fresh = [it for it in items.values()
                 if it.get("status") == "ok" and it.get("ai") and not it.get("needs_ai")
                 and (it.get("fetched_at") or 0) >= since and it["id"] != rule.get("from")
                 and it["id"] not in done and it["id"] not in deleted and it["id"] not in binned]
        fresh.sort(key=lambda it: it.get("fetched_at") or 0)
        for it in fresh[:limit]:
            if deadline and time.time() > deadline:
                break
            try:
                answer = fits(rule, it, run_ai)
            except Exception as e:
                log(f"rules: couldn't check {it['id']} ({str(e)[:120]})")
                continue
            if answer is None:
                continue  # ask again next run
            counts["checked"] += 1
            if answer:
                try:
                    site.call("apply", post=snapshot(it), actions=rule["actions"], rule=rule["id"])
                    counts["done"] += 1
                    if any(a.get("type") == "bin" for a in rule["actions"]):
                        binned.add(it["id"])
                except Exception as e:
                    counts["failed"] += 1
                    log(f"rules: {rule.get('name')} on {it['id']} failed ({str(e)[:160]})")
                    continue
            done.add(it["id"])
        seen[rule["id"]] = sorted(done)
    store.put_json("data/rules_seen.json", seen)
    if counts["done"] or counts["failed"]:
        log(f"rules: {counts}")
    return counts
