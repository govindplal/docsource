"""How strongly each save is connected to the others: a weight per pair, from the vectors of what they're about.

The weight is how close two saves are in meaning (0 to 1), the same from both sides. A long document counts with
its closest part. Every save keeps all its very close ones, however many, and its next closest ones too, so the
weaker connections are there with their weight even when the site doesn't show them. The site adds what else it
knows (shared tags, links, places, the ones you made or follow) when it shows them: site/app.js connectionsOf.

Kept in D1 (table `near`, one row per save), so opening a save or asking over MCP reads one row. The vectors are
kept packed in R2 (search/meaning.npz), so a run only reads the ones that changed and does nothing when none did.
"""
from __future__ import annotations

import hashlib
import io
import json
from concurrent.futures import ThreadPoolExecutor

import numpy as np

CLOSE = 0.78      # very close: always connected, all of them (the same in site/app.js and lib/connections.js)
FLOOR = 0.65      # under this two saves have nothing to do with each other
WEAKER = 50       # how many each keeps at least, when there aren't that many very close ones
PACKED = "search/meaning.npz"
BATCH = 40


def pairs(owner: np.ndarray, first: np.ndarray, vectors: np.ndarray) -> np.ndarray:
    """The weight of every pair. `owner`: whose vector each row is, in order. `first`: the row of each one's own meaning."""
    starts = np.flatnonzero(np.r_[True, owner[1:] != owner[:-1]])
    close = np.maximum.reduceat(vectors[first] @ vectors.T, starts, axis=1)
    close = np.maximum(close, close.T)
    np.fill_diagonal(close, 0)
    return close


def strongest(row: np.ndarray) -> list[int]:
    order = np.argsort(-row, kind="stable")
    return [int(k) for k in order[:max(WEAKER, int((row >= CLOSE).sum()))] if row[k] >= FLOOR]


def update(store, site, known: dict, read) -> dict:
    """Weigh again if any vector changed. `known` is the index state (its "c" says what D1 has); `read(id)` gives
    a save's own vectors, its meaning first, or [] if it has none."""
    want = {i: p["v"] for i, p in known.items() if p.get("v") and any(v.endswith("#p") for v in p.get("vids") or [])}
    have: dict[str, tuple[str, np.ndarray]] = {}
    raw = store.get_bytes(PACKED)
    if raw:
        with np.load(io.BytesIO(raw)) as z:
            ids, sigs, owner, vectors = z["ids"], z["sigs"], z["owner"], z["vectors"]
        cuts = np.searchsorted(owner, np.arange(len(ids) + 1))
        have = {str(i): (str(sigs[k]), vectors[cuts[k]:cuts[k + 1]]) for k, i in enumerate(ids)}
    stale = [i for i, sig in want.items() if have.get(i, ("",))[0] != sig]
    dropped = [i for i, p in known.items() if p.get("c") and i not in want]
    if not stale and not dropped and have.keys() == want.keys() and all(known[i].get("c") for i in want):
        return {"weighed": 0}
    with ThreadPoolExecutor(16) as pool:
        for i, own in zip(stale, pool.map(read, stale)):
            have[i] = (want[i], np.asarray(own, dtype=np.float32).reshape(len(own), -1))
    ids = [i for i in want if len(have[i][1])]
    changed: list[tuple[str, str]] = [(i, "") for i in dropped]
    if ids:
        sizes = [len(have[i][1]) for i in ids]
        owner = np.repeat(np.arange(len(ids)), sizes)
        vectors = np.concatenate([have[i][1] for i in ids])
        close = pairs(owner, np.r_[0, np.cumsum(sizes)[:-1]], vectors)
        for k, i in enumerate(ids):
            others = json.dumps([[ids[j], round(float(close[k, j]), 3)] for j in strongest(close[k])], separators=(",", ":"))
            if known[i].get("c") != _sign(others):
                changed.append((i, others))
        out = io.BytesIO()
        np.savez(out, ids=np.array(ids), sigs=np.array([want[i] for i in ids]), owner=owner, vectors=vectors)
        store.put_bytes(PACKED, out.getvalue(), "application/octet-stream")
    for n in range(0, len(changed), BATCH):
        site.call("near", rows=changed[n:n + BATCH])
        for i, others in changed[n:n + BATCH]:
            if others:
                known[i]["c"] = _sign(others)
            else:
                known[i].pop("c", None)
    return {"weighed": len(changed), "saves": len(ids)}


def _sign(text: str) -> str:
    return hashlib.sha1(text.encode()).hexdigest()[:12]
