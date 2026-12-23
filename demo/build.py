"""Builds a small demo library with the real pipeline: real posts and pages, the site's AI and embeddings.
Writes to ./demo/store; nothing goes to the real library."""
import json, shutil, sys, tempfile, time, traceback
from pathlib import Path
sys.path.insert(0, ".")
from pipeline import analyze, docs, run, search, web
from pipeline.links import Link
from pipeline.store import LocalStore

OUT = Path("demo/store").resolve(); store = LocalStore(str(OUT)); items = {}; now = int(time.time())
POSTS = [("x", "1363929492138254340"), ("x", "1631778751104122881"), ("x", "1560058064908214273"), ("x", "1397934111696822273"),
         ("x", "1397934126418874368"), ("x", "1397934153774112771"), ("x", "1397934131787407360"), ("x", "1397934119263346693"),
         ("x", "1397934157548994567"), ("x", "1397934160740864003"), ("x", "1630653490279096323"), ("x", "1970856953640530375"),
         ("x", "2041030763387166863"), ("x", "1489319970324496386"), ("ig", "B4A3Fsup8q0"), ("ig", "BXVhvIYB84n"), ("ig", "CtB1qoCuFup")]
PAGES = ["https://huggingface.co/learn/agents-course", "https://roadmap.sh/ai-engineer", "https://cs50.harvard.edu/x/",
         "https://en.wikipedia.org/wiki/Spaced_repetition", "https://science.nasa.gov/mission/mars-2020-perseverance/",
         "https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Grid_layout"]
MUNNAR = """## Saturday

- Leave Kochi at 5 am, breakfast at Adimali
- Tea museum before noon, it gets busy after lunch
- Sunset at Pothamedu viewpoint

## Sunday

- Jeep to Kolukkumalai for sunrise, book the night before
- Top Station on the way back if the fog clears

## Pack

Rain jacket, cash for the jeep, a warm layer. It drops to 10 degrees at night"""
EVALS = """## What I want to remember

An agent is a model in a loop with tools. Most failures come from the tools, not the model

- Give each tool one job and a name that says it
- Return errors the model can act on
- Keep a log of every step, it's the only way to debug

## Evals first

Write ten real tasks before building anything. Run them after every change, and read the transcripts instead of only the score"""
DOCS = [{"id": "nt:munnar", "title": "Munnar weekend plan", "type": "Notion page", "path": "Trips", "url": "https://www.notion.so/", "text": MUNNAR},
        {"id": "nt:agents", "title": "Notes on building agents", "type": "Notion page", "path": "Learning", "url": "https://www.notion.so/", "text": EVALS},
        {"id": "gd:budget", "title": "Munnar trip budget", "type": "Google Sheet", "path": "Trips", "url": "https://docs.google.com/", "name": "file.csv",
         "text": "| Item | Cost |\n|---|---|\n| Homestay, 1 night | 3,200 |\n| Jeep to Kolukkumalai | 2,500 |\n| Fuel | 2,400 |\n| Food | 1,800 |\n| Tea museum | 250 |"}]

try:
    for n, (p, i) in enumerate(POSTS):
        link = Link(p, i); link.saved_at = now - n * 7000
        try:
            it = run._fetch_one(store, link); items[it["id"]] = it
            print("post", n, it["platform"], (it.get("ai") or {}).get("display"), it.get("ai_error"), flush=True)
        except Exception as e: print("post", n, "failed", type(e).__name__, str(e)[:120], flush=True)
    for n, d in enumerate(DOCS): store.put_json(f"docs-inbox/{d['id'].replace(':','_')}.1.json", {**d, "modified_at": now - 3000 - n * 9000})
    import requests, hashlib
    pdf = requests.get("https://mars.nasa.gov/files/mars2020/Mars2020_Fact_Sheet.pdf", timeout=60).content
    store.put_bytes("media/up/factsheet/original.pdf", pdf)
    store.put_json("docs-inbox/up_factsheet.1.json", {"id": "up:factsheet", "title": "Mars 2020 fact sheet", "name": "Mars2020_Fact_Sheet.pdf", "mime": "application/pdf", "file": "media/up/factsheet/original.pdf", "modified_at": now - 40000})
    for n, u in enumerate(PAGES):
        i = "wb_" + hashlib.sha256(u.rstrip("/").encode()).hexdigest()[:24]
        store.put_json(f"docs-inbox/{i}.1.json", {"id": i.replace("_", ":", 1), "url": u})
    print("docs", docs.take_inbox(store, items, set())[0], flush=True)
    for it in items.values():
        if it.get("doc"):
            run._sort_doc(it, store); print("doc", it["platform"], it["doc"].get("web"), it.get("ai_error"), it.get("needs_ai"), flush=True)

    # The search index, kept in a file instead of sent to the site: only the embeddings are asked for
    kept = []
    real = search.Site.call
    def call(self, op, **body):
        if op == "embed": return real(self, op, **body)
        if op == "status": return {"success": True, "db": True, "vectors": True}
        kept.append({"op": op, **body}); return {"success": True, "posts": 0, "count": 0}
    search.Site.call = call
    try: print("index", search.index(store, items, time.time() + 1500, analyze._site_proof))
    except Exception: traceback.print_exc()
    Path("demo/index.json").write_text(json.dumps(kept))
    qs = json.loads(Path("demo/queries.json").read_text()); site = search.Site(analyze._site_proof)
    vecs = site.embed([{"text": f"task: search result | query: {q}"} for q in qs])
    Path("demo/query_vectors.json").write_text(json.dumps(dict(zip(qs, vecs))))
finally:
    analyze.finish()
Path("demo/items.json").write_text(json.dumps(list(items.values()), ensure_ascii=False, indent=1))
for f in OUT.rglob("*.mp4"): f.unlink()  # fetched again where they're needed
