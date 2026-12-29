"""Several people's libraries in one bucket: each has a sync of its own, and none sees another's."""
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
from pathlib import Path

from pipeline import analyze, config, search
from pipeline.store import LocalStore, Within, others

ROOT = Path(__file__).resolve().parent.parent


class People(unittest.TestCase):
    def test_a_part_looks_like_a_whole_store(self):
        root = LocalStore(tempfile.mkdtemp())
        jane = Within(root, "aaaaaaaa")
        root.put_json("data/index.json", {"items": ["owner"]})
        jane.put_json("data/index.json", {"items": ["jane"]})
        jane.put_bytes("inbox/a.txt", b"x")
        jane.move("inbox/a.txt", "inbox/done/a.txt")
        self.assertEqual(jane.list("inbox/"), ["inbox/done/a.txt"])
        self.assertEqual(root.list("inbox/"), [])
        jane.delete("data/index.json")
        self.assertEqual(root.get_json("data/index.json"), {"items": ["owner"]})

    def test_syncs_run_side_by_side(self):
        root = LocalStore(tempfile.mkdtemp())
        root.put_json("auth/people.json", {"people": {"aaaaaaaa": {"email": "a@b.c"}, "bbbbbbbb": {"email": "b@b.c", "out": True}}})
        self.assertEqual(others(root), ["aaaaaaaa"])
        env = {k: v for k, v in os.environ.items() if not k.startswith(("R2_", "CF_", "NOTION_", "PERSON"))}
        whose = {"": (root, "owner"), "aaaaaaaa": (Within(root, "aaaaaaaa"), "jane")}
        for store, words in whose.values():
            for n in range(30):
                store.put_json(f"docs-inbox/nb_{n}.1.json", {"id": f"nb:{n}", "title": words, "text": words, "type": "Note", "modified_at": 1})
        runs = [subprocess.Popen([sys.executable, "-m", "pipeline", "sync"], cwd=ROOT, env={**env, "LOCAL_STORE": str(root.root), "PERSON": who},
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True) for who in whose]
        for run in runs:
            said = run.communicate(timeout=120)[0]
            self.assertEqual(run.returncode, 0, said)
            self.assertNotIn("a@b.c", said)  # the log is public
        for store, words in whose.values():
            index = store.get_json("data/index.json")
            self.assertEqual(len(index["items"]), 30)
            self.assertNotIn({"owner": "jane", "jane": "owner"}[words], json.dumps(index))
            self.assertEqual(store.list("docs-inbox/"), [])

    def test_a_run_leaves_the_others_key_alone(self):
        root = LocalStore(tempfile.mkdtemp())
        root.put_json("auth/sort-ai/theirs.json", {"created": int(time.time()) - 3600})
        root.put_json("auth/sort-ai/left.json", {"created": int(time.time()) - 9 * 3600})
        with mock.patch.object(config, "LOCAL_STORE", str(root.root)), mock.patch.object(analyze, "_site_key", [None]):
            key = analyze._site_proof()
            self.assertEqual(root.list("auth/sort-ai/"), sorted([f"auth/sort-ai/{key}.json", "auth/sort-ai/theirs.json"]))
            analyze.finish()
        self.assertEqual(root.list("auth/sort-ai/"), ["auth/sort-ai/theirs.json"])

    def test_the_owners_notion_is_only_the_owners(self):
        said = subprocess.run([sys.executable, "-c", "from pipeline import config; print(config.NOTION_TOKEN)"], cwd=ROOT,
                              env={**os.environ, "NOTION_TOKEN": "owners", "PERSON": "aaaaaaaa"}, capture_output=True, text=True).stdout
        self.assertEqual(said.strip(), "None")

    def test_modals_rules_do_each_library(self):
        from cloud import brain
        bucket = {"auth/people.json": {"people": {"aaaaaaaa": {"email": "a@b.c"}}}, "auth/modal-call/1.json": {}}
        for at in ("", "people/aaaaaaaa/"):
            bucket[f"{at}data/rules.json"] = {"rules": [{"id": "r", "enabled": True}]}
            bucket[f"{at}data/index.json"] = {"items": [{"id": f"x:{at and 'jane' or 'owner'}"}]}

        class R2(brain.R2):
            def __init__(self, who=""):
                self.who, self.at = who, f"people/{who}/" if who else ""

            get_json = lambda self, key, default=None: bucket.get(self.at + key, default)
            put_json = lambda self, key, data: bucket.__setitem__(self.at + key, data)
            delete = lambda self, key: bucket.pop(self.at + key, None)
            keys = lambda self, prefix: [k[len(self.at):] for k in list(bucket) if k.startswith(self.at + prefix)]
            age = lambda self, key: 9999
        did = []
        with mock.patch.object(brain, "R2", R2), mock.patch("pipeline.rules.work", lambda store, items: {"pairs": 1, "backfill": []}), \
                mock.patch("pipeline.rules.run", lambda store, items, site, **_: did.append((list(items), site.who, store.at))):
            for who in ("", "aaaaaaaa"):
                brain.Rules(who=who).run.local()
        self.assertEqual(did, [(["x:owner"], "", ""), (["x:jane"], "aaaaaaaa", "people/aaaaaaaa/")])
        self.assertFalse([k for k in bucket if "modal" in k])  # no keys left, and none in anyone's own part

    def test_a_full_index_means_words_only(self):
        class Site:
            used_up = False

            def __init__(self):
                self.ops = []

            def call(self, op, **body):
                self.ops.append(op)
                return {"db": True, "vectors": True, "ai": True, "success": True}

            def embed(self, inputs):
                raise AssertionError("nothing to embed")
        site, item = Site(), {"id": "x:1", "platform": "x", "status": "ok", "text": "hello", "media": [], "saved_at": 1}
        config.PERSON = "aaaaaaaa"
        try:
            search.index(LocalStore(tempfile.mkdtemp()), {"x:1": item}, float("inf"), None, site=site, elsewhere=19401)
        finally:
            config.PERSON = ""
        self.assertIn("words", site.ops)
        self.assertNotIn("vectors", site.ops)


if __name__ == "__main__":
    unittest.main()
