"""python -m pipeline <command>

  sync              read the inbox, fetch new posts, run the AI, update the index
  add FILE|LINK...  put an export file or links into the inbox (use - for stdin)
  smoke             fetch one X post and one Instagram reel into a temp folder (no AI, no R2)
  rules             start your rules on Modal
  connect, update   someone's own accounts (own.py): set them up, or give them the latest code
  check             test the R2 and AI settings without adding anything to the library
"""
import sys
import tempfile
import time
from pathlib import Path


def cmd_add(args: list[str]) -> None:
    from .store import open_store

    store = open_store()
    stamp = time.strftime("%Y%m%d-%H%M%S")
    loose = []
    for arg in args:
        if arg == "-":
            loose.append(sys.stdin.read())
        elif Path(arg).is_file():
            path = Path(arg)
            store.put_bytes(f"inbox/{stamp}-{path.name}", path.read_bytes())
            print(f"added {path.name}")
        else:
            loose.append(arg)
    if loose:
        store.put_bytes(f"inbox/{stamp}-links.txt", "\n".join(loose).encode())
        print(f"added {len(loose)} link(s)")


def cmd_smoke() -> None:
    import os

    os.environ["LOCAL_STORE"] = tempfile.mkdtemp(prefix="ds-smoke-")
    from . import config

    config.LOCAL_STORE = os.environ["LOCAL_STORE"]
    from .links import Link
    from .run import process_link
    from .store import open_store

    store = open_store()
    ok = True
    for link in (Link("x", "2083335902705934423"), Link("ig", "DPPHHjlkTgr"), Link("ig", "DPjhm_UEzM4")):
        try:
            item = process_link(store, link, Path(tempfile.mkdtemp()))
            kinds = ",".join(m["type"] for m in item["media"])
            print(f"::notice title=smoke {link.key}::ok, media: {kinds or 'none'}, "
                  f"text: {item['text'][:60]!r}")
        except Exception as e:
            ok = False
            print(f"::error title=smoke {link.key}::{str(e)[:300]}")
    sys.exit(0 if ok else 1)


def cmd_check() -> None:
    """A one-time measurement of what a post costs on Workers AI. Changes nothing, and prints averages only."""
    import random, resource, tempfile
    from pathlib import Path
    from . import analyze
    from .store import open_store

    store, CAP = open_store(), 3500
    items = [it for it in store.get_json("data/index.json", {})["items"]
             if it.get("status") == "ok" and it.get("platform") in ("ig", "x") and it.get("media") and all(m.get("key") for m in it["media"])]
    random.Random(7).shuffle(items)
    analyze.MAX_WA_IMAGES = analyze.WA_FRAMES = 10
    calls, run = [], analyze._wa_run

    def counted(model, payload, timeout=240):
        t = time.time(); res = run(model, payload, timeout); u = res.get("usage") or {}
        speech = "whisper" in model
        minutes = float((res.get("transcription_info") or {}).get("duration") or 0) / 60
        n = minutes * 46.63 if speech else (u.get("prompt_tokens", 0) * 9.091 + u.get("completion_tokens", 0) * 27.273) / 1000
        c = payload if speech else payload["messages"][0]["content"]
        calls.append({"kind": "speech" if speech else "look" if any(x["type"] == "image_url" for x in c) else "caption", "n": n, "s": time.time() - t,
                      "in": u.get("prompt_tokens", 0), "out": u.get("completion_tokens", 0), "pics": 0 if speech else sum(x["type"] == "image_url" for x in c), "min": minutes})
        return res

    analyze._wa_run = counted
    enough = posts = failed = files_n = size = 0
    cpu0, start, why = resource.getrusage(resource.RUSAGE_CHILDREN), time.time(), "sample done"
    try:
        for it in items[:25]:
            if sum(c["n"] for c in calls) > CAP:
                why = "reached the cap"; break
            with tempfile.TemporaryDirectory() as d:
                files = []
                for i, m in enumerate(it["media"]):
                    data = store.get_bytes(m["key"]) or b""
                    path = Path(d) / f"{i}{Path(m['key']).suffix}"; path.write_bytes(data)
                    size += len(data); files_n += 1
                    files.append((path, m["type"]))
                try:
                    out = analyze.analyze(it, files, Path(d))
                    posts += 1; enough += out.get("step") == "caption"
                except analyze.RateLimited:
                    why = "the day's free allowance ran out"; break
                except Exception as e:
                    failed += 1; print("one failed:", type(e).__name__)
    finally:
        analyze.finish()
    cpu = resource.getrusage(resource.RUSAGE_CHILDREN)
    print(f"RESULT posts={posts} failed={failed} caption_enough={enough} why={why} MB_per_post={size / 1e6 / max(1, posts):.1f} files_per_post={files_n / max(1, posts):.1f} "
          f"seconds_per_post={(time.time() - start) / max(1, posts):.1f} ffmpeg_cpu_s_per_post={(cpu.ru_utime + cpu.ru_stime - cpu0.ru_utime - cpu0.ru_stime) / max(1, posts):.1f} neurons={sum(c['n'] for c in calls):.0f}")
    for k in ("caption", "look", "speech"):
        cs = [c for c in calls if c["kind"] == k]
        if cs:
            avg = lambda f: sum(c[f] for c in cs) / len(cs)
            print(f"RESULT {k}: calls={len(cs)} neurons={avg('n'):.1f} seconds={avg('s'):.1f} in={avg('in'):.0f} out={avg('out'):.0f} pics={avg('pics'):.1f} minutes={avg('min'):.2f}")


def main() -> None:
    args = sys.argv[1:]
    cmd = args[0] if args else "help"
    if cmd == "sync":
        from . import own
        from .run import sync
        own.become()
        sync()
    elif cmd in ("connect", "update", "rules"):
        from . import own
        getattr(own, cmd)()
    elif cmd == "add" and len(args) > 1:
        cmd_add(args[1:])
    elif cmd == "smoke":
        cmd_smoke()
    elif cmd == "check":
        cmd_check()
    elif cmd == "search-eval":
        import os

        from . import analyze, search
        from .store import open_store
        queries = [q.strip() for q in (os.environ.get("EVAL_QUERIES") or " ".join(args[1:])).split("|") if q.strip()]
        try:
            search.evaluate(open_store(), queries, analyze._site_proof)
        finally:
            analyze.finish()
    else:
        print(__doc__)


if __name__ == "__main__":
    main()
