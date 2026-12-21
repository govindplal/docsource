"""Start the deployed Modal job without waiting for it: `python cloud/start.py [limit]`."""
import sys

import modal

limit = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].strip() else 0
job = modal.Function.from_name("docsource-ai", "sort_backlog")
job.spawn(limit=limit)
print(f"Started sorting {'every post waiting for AI' if not limit else f'up to {limit} posts'} on a Modal GPU. "
      "Progress shows in the site's status line; results join the library at the next sync")
