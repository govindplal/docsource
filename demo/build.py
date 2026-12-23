"""Second pass: the search vectors for the demo library, with the site's embeddings."""
import json, sys, tempfile, time
from pathlib import Path
sys.path.insert(0, ".")
from pipeline import analyze, instagram, run, search, x
from pipeline.store import LocalStore
OUT = Path("demo/store").resolve(); store = LocalStore(str(OUT))
items = {i["id"]: i for i in json.loads(Path("demo/items.json").read_text())}
for i in items.values():
    if i["platform"] in ("x", "ig") and any(m["type"] == "video" for m in i["media"]):
        code = i["id"].split(":")[1]
        again = x.fetch(code) if i["platform"] == "x" else instagram.fetch(code)
        again["id"] = i["id"]; run._store_media(store, again, Path(tempfile.mkdtemp()))
if "--media" in sys.argv: raise SystemExit
for f in (OUT / "search").glob("*.json"): f.unlink()
# Things you'd keep: the aurora posts, which the AI took for fun
keep = {"x:1631778751104122881": True, "x:1560058064908214273": True}
store.put_json("data/keep.json", keep)
kept, real = [], search.Site.call
def call(self, op, **body):
    if op == "embed": return real(self, op, **body)
    if op == "status": return {"success": True, "db": True, "vectors": True, "ai": True}
    kept.append({"op": op, **body}); return {"success": True, "posts": 0, "count": 0}
search.Site.call = call
analyze._site_proof()  # once, before the workers start
try:
    print("index", search.index(store, items, time.time() + 1500, analyze._site_proof))
    qs = json.loads(Path("demo/queries.json").read_text())
    vecs = search.Site(analyze._site_proof).embed([{"text": f"task: search result | query: {q}"} for q in qs])
    Path("demo/query_vectors.json").write_text(json.dumps({q: search.shorten(search.decode(v), 768) for q, v in zip(qs, vecs)}))
finally: analyze.finish()
Path("demo/index.json").write_text(json.dumps(kept))
for f in OUT.rglob("*.mp4"): f.unlink()
