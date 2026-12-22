"""Rules the AI learned, done by the sync to new posts (pipeline/rules.py)."""
import json
import tempfile
import unittest

from pipeline import rules
from pipeline.store import LocalStore


class Site:
    def __init__(self):
        self.calls = []

    def call(self, op, **body):
        self.calls.append((op, body))
        return {"success": True}


def post(i, category, fetched=2000, **ai):
    return {"id": f"ig:{i}", "platform": "ig", "status": "ok", "fetched_at": fetched, "text": f"caption {i}",
            "media": [{"type": "image", "key": f"media/ig/{i}/0.jpg"}],
            "ai": {"category": category, "title": f"Post {i}", **ai}}


class RulesTests(unittest.TestCase):
    def setUp(self):
        self.store = LocalStore(tempfile.mkdtemp())
        self.site = Site()
        self.places = {"id": "r1", "name": "Places to visit", "categories": ["Places to visit"], "check": "category",
                       "condition": "", "enabled": True, "created_at": 1_000_000, "from": "ig:0",
                       "actions": [{"type": "list", "list": "Places I want to visit", "photos": "pictures"}, {"type": "bin"}]}

    def save_rules(self, *rs):
        self.store.put_json("data/rules.json", {"rules": list(rs)})

    def test_category_rule_runs_once_on_new_matching_posts(self):
        self.save_rules(self.places)
        items = {p["id"]: p for p in [post(1, "Places to visit"), post(2, "Food and restaurants"),
                                      post(3, "Places to visit", fetched=500), post(0, "Places to visit")]}
        counts = rules.apply(self.store, items, self.site)
        self.assertEqual(counts["done"], 1)
        op, body = self.site.calls[0]
        self.assertEqual(op, "apply")
        self.assertEqual(body["post"]["id"], "ig:1")  # not the old post, nor the one the rule came from
        self.assertEqual(body["rule"], "r1")
        self.assertEqual(body["post"]["media"][0]["key"], "media/ig/1/0.jpg")
        # Next run: nothing again
        self.site.calls.clear()
        rules.apply(self.store, items, self.site)
        self.assertEqual(self.site.calls, [])

    def test_disabled_and_binned_posts_are_left(self):
        self.save_rules({**self.places, "enabled": False})
        items = {"ig:1": post(1, "Places to visit")}
        self.assertEqual(rules.apply(self.store, items, self.site)["done"], 0)
        self.save_rules(self.places)
        self.store.put_json("data/bin.json", {"ids": {"ig:1": {"at": 1}}})
        self.assertEqual(rules.apply(self.store, items, self.site)["done"], 0)

    def test_ai_rule_asks_and_waits_when_it_cannot(self):
        rule = {**self.places, "id": "r2", "check": "ai", "categories": [], "condition": "a waterfall trek"}
        self.save_rules(rule)
        items = {"ig:1": post(1, "Places to visit", summary="Waterfall trek in Wayanad"), "ig:2": post(2, "Places to visit")}
        # No AI this run: nothing done, nothing marked seen
        self.assertEqual(rules.apply(self.store, items, self.site, run_ai=None)["checked"], 0)
        asked = []

        def run_ai(model, payload):
            text = payload["messages"][1]["content"]
            asked.append(text)
            return {"choices": [{"message": {"content": json.dumps({"match": "Waterfall" in text})}}]}

        counts = rules.apply(self.store, items, self.site, run_ai=run_ai)
        self.assertEqual((counts["checked"], counts["done"]), (2, 1))
        self.assertIn("a waterfall trek", asked[0])
        self.assertEqual([b["post"]["id"] for _, b in self.site.calls], ["ig:1"])

    def test_failed_apply_is_tried_again(self):
        self.save_rules(self.places)

        class Broken(Site):
            def call(self, op, **body):
                raise RuntimeError("site down")

        items = {"ig:1": post(1, "Places to visit")}
        self.assertEqual(rules.apply(self.store, items, Broken())["failed"], 1)
        self.assertEqual(rules.apply(self.store, items, self.site)["done"], 1)

    def test_unsorted_posts_wait(self):
        self.save_rules(self.places)
        items = {"ig:1": {**post(1, "Places to visit"), "needs_ai": True}}
        self.assertEqual(rules.apply(self.store, items, self.site)["checked"], 0)


if __name__ == "__main__":
    unittest.main()
