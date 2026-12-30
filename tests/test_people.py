"""Several people: each has a library, a sync and rules of their own."""
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
from pathlib import Path

from pipeline import analyze, config
from pipeline.store import LocalStore, others

ROOT = Path(__file__).resolve().parent.parent


class People(unittest.TestCase):
    def test_no_sync_before_their_account_is_connected(self):
        root = LocalStore(tempfile.mkdtemp())
        root.put_json("auth/people.json", {"people": {"aaaaaaaa": {"email": "a@b.c"}, "bbbbbbbb": {"email": "b@b.c", "out": True}}})
        self.assertEqual(others(root), ["aaaaaaaa"])
        root.put_json("docs-inbox/nb_1.1.json", {"id": "nb:1", "title": "owner's", "text": "owner's", "type": "Note", "modified_at": 1})
        had = root.list("")
        env = {k: v for k, v in os.environ.items() if not k.startswith(("R2_", "CF_", "NOTION_", "PERSON", "MODAL_"))}
        for state in (None, {"state": "setting up"}, {"state": "problem", "why": "no"}):
            if state:
                root.put_json("auth/cloud/aaaaaaaa.json", state)
            for cmd in ("sync", "rules"):
                run = subprocess.run([sys.executable, "-m", "pipeline", cmd], cwd=ROOT, env={**env, "LOCAL_STORE": str(root.root), "PERSON": "aaaaaaaa"}, capture_output=True, text=True)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertNotIn("a@b.c", run.stdout + run.stderr)  # the log is public
        self.assertEqual([k for k in root.list("") if not k.startswith("auth/cloud/")], had)  # the owner's library is as it was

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

    def test_modals_rules_and_clock_do_each_library(self):
        from cloud import brain
        whose = {"": {"auth/people.json": {"people": {"aaaaaaaa": {}, "bbbbbbbb": {}, "cccccccc": {}}}, "auth/modal-call/1.json": {},
                      "auth/cloud/aaaaaaaa.json": {"live": True}, "auth/cloud/bbbbbbbb.json": {"live": True, "modal": {"live": True}}}, "aaaaaaaa": {}}  # c hasn't connected
        for who, name in (("", "owner"), ("aaaaaaaa", "jane")):
            whose[who].update({"data/rules.json": {"rules": [{"id": "r", "enabled": True}]}, "data/index.json": {"items": [{"id": f"x:{name}"}]}})

        class R2(brain.R2):
            def __init__(self, who=""):
                self.has = whose[who]

            get_json = lambda self, key, default=None: self.has.get(key, default)
            put_json = lambda self, key, data: self.has.__setitem__(key, data)
            delete = lambda self, key: self.has.pop(key, None)
            keys = lambda self, prefix: [k for k in list(self.has) if k.startswith(prefix)]
            age = lambda self, key: 9999
        did, hours = [], []
        with mock.patch.object(brain, "R2", R2), mock.patch("pipeline.rules.work", lambda store, items: {"pairs": 1, "backfill": []}), \
                mock.patch("pipeline.rules.run", lambda store, items, site, **_: did.append((list(items), site.who, store.has is whose[site.who]))), \
                mock.patch.object(brain, "hour", mock.Mock(spawn=hours.append)):
            for who in ("", "aaaaaaaa"):
                brain.Rules(who=who).run.local()
            brain.clock.local()
        self.assertEqual(did, [(["x:owner"], "", True), (["x:jane"], "aaaaaaaa", True)])
        self.assertEqual(hours, ["", "aaaaaaaa"])  # b's own Modal has a clock
        self.assertFalse([k for has in whose.values() for k in has if "modal" in k])  # no keys left


if __name__ == "__main__":
    unittest.main()
