"""python -m pipeline <command>

  sync              read the inbox, fetch new posts, run Gemini, update the index
  add FILE|LINK...  put an export file or links into the inbox (use - for stdin)
  smoke             fetch one X post and one Instagram reel into a temp folder (no AI, no R2)
  check             test the R2 and AI settings without adding anything to the library
  serve [PORT]      preview the site against LOCAL_STORE (default port 8787)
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
    os.environ.pop("GEMINI_API_KEY", None)
    from . import config

    config.LOCAL_STORE, config.GEMINI_API_KEY = os.environ["LOCAL_STORE"], None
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


def analyze_backend():
    from . import analyze

    return analyze.backend()


def cmd_check() -> None:
    """Writes and reads one small file in R2 and makes one small AI request."""
    import json

    from . import config

    ok = True
    try:
        from .store import open_store

        store = open_store()
        stamp = int(time.time())
        store.put_json("data/healthcheck.json", {"checked_at": stamp})
        back = store.get_json("data/healthcheck.json", {})
        assert back.get("checked_at") == stamp, "read back a different value"
        print(f"::notice title=storage::R2 bucket {config.R2_BUCKET} can be written and read")
    except BaseException as e:
        ok = False
        print(f"::error title=storage::{type(e).__name__}: {str(e)[:300]}")

    if analyze_backend() in ("workers", "site"):
        try:
            import subprocess

            from . import analyze

            tmp = Path(tempfile.mkdtemp(prefix="ds-check-"))
            video = tmp / "check.mp4"
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=10:duration=3",
                            "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:v", "libx264",
                            "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(video)], check=True)
            item = {"id": "x:0", "platform": "x", "author": {"handle": "docsource"},
                    "text": "A settings check: a colour test pattern with a tone"}
            try:
                result = analyze.analyze_workers(item, [(video, "video")], tmp, always_look=True)
            finally:
                analyze.finish()
            print(f"::notice title=workers ai::{result['model']} answered through the {analyze.backend()}: "
                  f"{result['title']!r}, {result['category']}, shown as {result['display']}")
        except Exception as e:
            if "allowance" in str(e):
                print(f"::warning title=workers ai::the settings work, but today's free allowance is used up: {str(e)[:200]}")
            else:
                ok = False
                print(f"::error title=workers ai::{type(e).__name__}: {str(e)[:300]}")
    elif not config.GEMINI_API_KEY:
        ok = False
        print("::error title=ai::No AI is set up: the R2 settings (for the site's Workers AI) are missing")
    if analyze_backend() == "site" and config.SEARCH:
        # Search: the database and vector index bindings, and one text and two picture embeddings
        try:
            import base64
            import subprocess

            from . import analyze, search

            site = search.Site(analyze._site_proof)
            ready = site.call("status")
            print(f"::notice title=search::database {'ready' if ready.get('db') else 'missing'}, vector index "
                  f"{'ready' if ready.get('vectors') else 'missing'}")
            pictures = []
            for colour in ("red", "blue"):
                r = subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"color=c={colour}:size=256x256",
                                    "-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"], capture_output=True)
                pictures.append(base64.b64encode(r.stdout).decode())
            vecs = site.embed([{"text": "task: search result | query: a red square"},
                               {"image": pictures[0]}, {"image": pictures[1]}])
            q, red, blue = (search.shorten(search.decode(v)) for v in vecs)
            dot = lambda a, b: sum(x * y for x, y in zip(a, b))
            print(f"::notice title=search::embeddings {len(search.decode(vecs[0]))} long; 'a red square' is "
                  f"{dot(q, red):.3f} close to a red picture and {dot(q, blue):.3f} to a blue one")
        except Exception as e:
            ok = False
            print(f"::error title=search::{type(e).__name__}: {str(e)[:300]}")
        finally:
            analyze.finish()
    if analyze_backend() != "gemini":
        pass
    else:
        try:
            from google import genai

            client = genai.Client(api_key=config.GEMINI_API_KEY)
            resp = client.models.generate_content(model=config.GEMINI_MODEL, contents="Reply with the single word: ok")
            print(f"::notice title=gemini::{config.GEMINI_MODEL} answered {resp.text.strip()[:20]!r}")
        except Exception as e:
            ok = False
            print(f"::error title=gemini::{config.GEMINI_MODEL} failed: {str(e)[:250]}")
            try:
                names = [m.name.split("/")[-1] for m in genai.Client(api_key=config.GEMINI_API_KEY).models.list()
                         if "flash" in m.name and "generateContent" in (m.supported_actions or [])]
                print(f"::notice title=gemini models::available flash models: {', '.join(names[:12])}")
            except Exception:
                pass
    sys.exit(0 if ok else 1)


def main() -> None:
    args = sys.argv[1:]
    cmd = args[0] if args else "help"
    if cmd == "sync":
        from .run import sync
        sync()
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
    elif cmd == "serve":
        from .devserver import serve
        serve(int(args[1]) if len(args) > 1 else 8787)
    else:
        print(__doc__)


if __name__ == "__main__":
    main()
