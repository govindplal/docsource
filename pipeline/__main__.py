"""python -m pipeline <command>

  sync              read the inbox, fetch new posts, run Gemini, update the index
  add FILE|LINK...  put an export file or links into the inbox (use - for stdin)
  smoke             fetch one X post and one Instagram reel into a temp folder (no AI, no R2)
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
    elif cmd == "serve":
        from .devserver import serve
        serve(int(args[1]) if len(args) > 1 else 8787)
    else:
        print(__doc__)


if __name__ == "__main__":
    main()
