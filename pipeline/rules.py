"""Rules the AI learned from your instructions on the site, done to posts on Modal (cloud/brain.py).

A rule (data/rules.json, made by functions/api/act.js when you confirm a plan) says which posts it's
for (a sentence, and the categories they're in) and what to do: the actions you confirmed, run by the
site's lib/actions.js, so a rule does exactly what you saw.

Runs after each sync (hourly, and when your laptop comes on).
- New posts: checked against each rule in batches (at most NEW_WAIT after they arrive), so the GPU
  wakes up a few times a day at most.
- Older posts: at the first sync after you've been away for a while (data/settings.json
  away_minutes, 30 by default), every rule that hasn't been done to older posts yet is checked
  against all of them.

Every candidate goes to the AI with the rule and the post it was learned from: "yes" gets the
actions; "no" and "unsure" are left untouched. Posts not sorted yet wait. Each rule asks about each
post once (data/rules_state.json, which only this code writes). What was done shows on the site.
"""
from __future__ import annotations

import time

AWAY_MINUTES = 30        # default: how long you're away before older posts are done
NEW_WAIT = 2 * 3600      # new posts wait at most this long for a batch
NEW_BATCH = 15           # or less, once this many are waiting
VERDICTS = ("yes", "no", "unsure")


def log(msg: str) -> None:
    print(msg, flush=True)


def snapshot(item: dict) -> dict:
    """What actions need to know about a post (site/app.js snapshotOf sends the same)."""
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


def describe(post: dict) -> str:
    """A post in a few lines, for the AI."""
    lines = [
        post.get("title") and f"Title: {post['title']}",
        post.get("category") and f"Category: {post['category']}",
        post.get("place") and f"Place: {post['place']}",
        post.get("summary") and f"Summary: {post['summary']}",
        post.get("tags") and "Tags: " + ", ".join(post["tags"][:10]),
        post.get("caption") and f"Caption: {str(post['caption'])[:500]}",
    ]
    return "\n".join(x for x in lines if x) or "(nothing written)"


def rule_for(rule: dict) -> str:
    cats = rule.get("categories") or []
    what = rule.get("condition") or ""
    if cats and what:
        return f"{what} (in {' or '.join(cats)})"
    return what or f"posts in {' or '.join(cats)}"


SYSTEM = ("You decide whether a saved social media post is the kind of post a rule is for. "
          "Answer yes only when it clearly is, the way the example is. Answer no when it isn't. "
          "Answer unsure when you can't tell from what's there. Answer with one word: yes, no or unsure.")


def conversation(rule: dict, item: dict) -> list[dict]:
    example = rule.get("example") or {}
    told = f"\nThey told the AI: “{rule['instruction']}”" if rule.get("instruction") else ""
    return [
        {"role": "system", "content": SYSTEM},
        {"role": "user", "content": (
            f"The rule is for: {rule_for(rule)}{told}\n"
            f"It was learned from this post:\n{describe(example)}\n\n"
            f"The post to decide on:\n{describe(snapshot(item))}\n\n"
            "Is it the same kind of post? yes, no or unsure")},
    ]


def away_minutes(store) -> int:
    settings = store.get_json("data/settings.json", None) or {}
    try:
        return int(settings.get("away_minutes", AWAY_MINUTES))
    except (TypeError, ValueError):
        return AWAY_MINUTES


def last_active(store, rules: list[dict]) -> float:
    """When you last used the site (seconds): a page open, a rule made, something you did."""
    times = [(store.get_json("data/presence.json", None) or {}).get("at") or 0]
    times += [r.get("created_at") or 0 for r in rules]
    times += [e.get("at") or 0 for e in (store.get_json("data/activity.json", None) or {}).get("events") or []
              if e.get("by") == "you"]
    return max(times) / 1000


def sortable(item: dict) -> bool:
    """Sorted and readable: posts the AI hasn't sorted yet (unknown) wait."""
    return item.get("status") == "ok" and bool(item.get("ai")) and not item.get("needs_ai") \
        and bool((item.get("ai") or {}).get("category"))


def work(store, items: dict[str, dict], now: float | None = None) -> dict:
    """What to check now: [(rule, item)], the rules whose older posts are done this time, and why."""
    now = now or time.time()
    rules = [r for r in (store.get_json("data/rules.json", None) or {}).get("rules") or [] if r.get("enabled")]
    out = {"pairs": [], "backfill": [], "rules": rules, "reason": ""}
    if not rules:
        return out
    state = store.get_json("data/rules_state.json", None) or {}
    deleted = set((store.get_json("data/deleted.json", None) or {}).get("ids") or [])
    binned = set(((store.get_json("data/bin.json", None) or {}).get("ids") or {}).keys())
    away = away_minutes(store)
    quiet = now - last_active(store, rules)
    oldest_new, new_count = None, 0
    for rule in rules:
        st = state.get(rule["id"]) or {}
        seen = set(st.get("seen") or [])
        retry = set(st.get("retry") or [])
        older_due = st.get("backfill") != "done" and away > 0 and quiet >= away * 60
        since = (rule.get("created_at") or 0) / 1000
        cats = set(rule.get("categories") or [])
        for it in items.values():
            if it["id"] in seen or it["id"] in deleted or it["id"] in binned or it["id"] == rule.get("from"):
                continue
            if not sortable(it) or (cats and it["ai"].get("category") not in cats):
                continue
            if bool(it.get("doc")) != (str(rule.get("from") or "").split(":")[0] in ("nt", "gd", "up", "nb")):
                continue  # a rule learned from a post leaves your documents alone, and the other way round
            new = (it.get("fetched_at") or 0) >= since or it["id"] in retry
            if not new and not older_due:
                continue
            out["pairs"].append((rule, it))
            if new:
                new_count += 1
                oldest_new = min(oldest_new or now, it.get("fetched_at") or now)
        if older_due:
            out["backfill"].append(rule["id"])
    if out["backfill"]:
        out["reason"] = f"you've been away {int(quiet // 60)} min: older posts for {len(out['backfill'])} rule(s)"
    elif new_count and (new_count >= NEW_BATCH or now - (oldest_new or now) >= NEW_WAIT):
        out["reason"] = f"{new_count} new post(s)"
    else:
        out["pairs"] = []  # new posts wait for a bigger batch
    return out


def run(store, items: dict[str, dict], site, check, now: float | None = None, deadline: float | None = None) -> dict:
    """Check what's due with check(conversations) → ["yes"|"no"|"unsure", …] (one GPU batch), then do
    each rule to the posts that fit through site.call("apply", …)."""
    todo = work(store, items, now)
    counts = {"checked": 0, "done": 0, "unsure": 0, "failed": 0, "reason": todo["reason"]}
    if not todo["pairs"] and not todo["backfill"]:
        return counts
    state = store.get_json("data/rules_state.json", None) or {}
    log(f"rules: checking {len(todo['pairs'])} post(s), {todo['reason']}")
    verdicts = check([conversation(rule, it) for rule, it in todo["pairs"]]) if todo["pairs"] else []
    binned = set(((store.get_json("data/bin.json", None) or {}).get("ids") or {}).keys())
    order = {r["id"]: i for i, r in enumerate(todo["rules"])}
    per_rule: dict[str, dict] = {}
    finished = True
    pairs = sorted(zip(todo["pairs"], verdicts), key=lambda x: (x[0][1].get("fetched_at") or 0, order[x[0][0]["id"]]))
    for (rule, it), verdict in pairs:
        if deadline and time.time() > deadline:
            finished = False
            break
        verdict = verdict if verdict in VERDICTS else "unsure"
        st = state.setdefault(rule["id"], {})
        seen = st.setdefault("seen", [])
        tally = per_rule.setdefault(rule["id"], {"checked": 0, "matched": 0, "unsure": 0})
        counts["checked"] += 1
        tally["checked"] += 1
        if verdict == "yes" and it["id"] not in binned:
            try:
                site.call("apply", post=snapshot(it), actions=rule["actions"], rule=rule["id"])
            except Exception as e:  # tried again next time
                counts["failed"] += 1
                if it["id"] not in st.setdefault("retry", []):
                    st["retry"].append(it["id"])
                log(f"rules: {rule.get('name')} on {it['id']} failed ({str(e)[:160]})")
                continue
            if it["id"] in st.get("retry", []):
                st["retry"].remove(it["id"])
            counts["done"] += 1
            tally["matched"] += 1
            if any(a.get("type") == "bin" for a in rule.get("actions") or []):
                binned.add(it["id"])
        elif verdict == "unsure":
            counts["unsure"] += 1
            tally["unsure"] += 1
        seen.append(it["id"])
    stamp = int(now or time.time())
    for rid in todo["backfill"] if finished else []:
        st = state.setdefault(rid, {})
        t = per_rule.get(rid, {"checked": 0, "matched": 0, "unsure": 0})
        st.update(backfill="done", backfill_at=stamp, older_checked=t["checked"], older_matched=t["matched"],
                  older_unsure=t["unsure"])
    for rid, t in per_rule.items():
        st = state[rid]
        st["checked"] = st.get("checked", 0) + t["checked"]
        st["matched"] = st.get("matched", 0) + t["matched"]
        st["last_at"] = stamp
    store.put_json("data/rules_state.json", state)
    log(f"rules: {counts}")
    return counts
