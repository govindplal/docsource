"""Start a deployed Modal job without waiting for it: `python cloud/start.py [limit] [sort|transcribe]`."""
import sys

import modal

limit = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].strip() else 0
job = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2].strip() else "sort"
if job == "transcribe":
    modal.Function.from_name("docsource-ai", "transcribe_backlog").spawn(limit=limit)
    print(f"Started transcribing {'every library video' if not limit else f'up to {limit} posts'} with timestamps "
          "on a Modal GPU. The sync's search step picks them up")
else:
    modal.Function.from_name("docsource-ai", "sort_backlog").spawn(limit=limit)
    print(f"Started sorting {'every post waiting for AI' if not limit else f'up to {limit} posts'} on a Modal GPU. "
          "Progress shows in the site's status line; results join the library at the next sync")
