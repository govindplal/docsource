"""The latest commits in your public repositories, one sign of what you're working on (lib/doing.js). By repository and not
by author, because commits a coding agent makes for you carry its name. Messages only, never the code."""
from __future__ import annotations

import time
from datetime import datetime, timezone

import requests

DAYS, REPOS, EACH = 14, 5, 12


def commits(owner: str, token: str | None, get=requests.get) -> list[dict]:
    since = datetime.fromtimestamp(time.time() - DAYS * 86400, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    headers = {"accept": "application/vnd.github+json", **({"authorization": f"Bearer {token}"} if token else {})}

    def ask(path: str, **params) -> list:
        r = get(f"https://api.github.com{path}", params=params, headers=headers, timeout=30)
        return r.json() if r.ok else []  # an empty repository answers 409

    out = []
    for repo in ask(f"/users/{owner}/repos", sort="pushed", per_page=REPOS):
        if repo.get("fork") or repo.get("private") or (repo.get("pushed_at") or "") < since:
            continue
        for c in ask(f"/repos/{repo['full_name']}/commits", since=since, per_page=EACH):
            at = datetime.fromisoformat(c["commit"]["committer"]["date"].replace("Z", "+00:00"))
            out.append({"repo": repo["name"], "message": c["commit"]["message"].split("\n")[0][:200], "at": int(at.timestamp())})
    return sorted(out, key=lambda c: -c["at"])
