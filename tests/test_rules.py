"""Rules the AI learned, done on Modal to posts that fit (pipeline/rules.py)."""
import tempfile
import time
import unittest

from pipeline import rules
from pipeline.store import LocalStore

NOW = 2_000_000_000.0
CREATED = (NOW - 3 * 3600) * 1000  # the rule was made 3 hours ago (ms, as the site writes it)


class Site:
    def __init__(self):
        self.calls = []

    def call(self, op, **body):
        self.calls.append((op, body))
        return {"success": True}


def post(i, category, fetched, **ai):
    return {"id": f"ig:{i}", "platform": "ig", "status": "ok", "fetched_at": fetched, "text": f"caption {i}",
            "media": [{"type": "image", "key": f"media/ig/{i}/0.jpg"}],
            "ai": {"category": category, "title": f"Post {i}", **ai}}


class RulesTests(unittest.TestCase):
    def setUp(self):
        self.store = LocalStore(tempfile.mkdtemp())
        self.site = Site()
        self.asked = []
        self.rule = {"id": "r1", "name": "Places", "categories": ["Places to visit"], "condition": "a place to travel to",
                     "check": "category", "enabled": True, "created_at": CREATED, "from": "ig:0",
                     "instruction": "add to places I want to visit and remove it",
                     "example": {"title": "Athirappilly falls", "category": "Places to visit"},
                     "actions": [{"type": "list", "list": "Places I want to visit", "photos": "pictures"}, {"type": "bin"}]}
        self.store.put_json("data/rules.json", {"rules": [self.rule]})
        old, new = NOW - 30 * 86400, NOW - 1800
        self.items = {p["id"]: p for p in [
            post(0, "Places to visit", old),                                   # the rule came from this one
            post(1, "Places to visit", new, title="Munnar tea hills"),         # new, fits
            post(2, "Places to visit", new, title="15 places to see (unsure)"),  # new, the AI isn't sure
            post(3, "Food and restaurants", new),                              # new, another category
            post(4, "Places to visit", old, title="Vagamon pines"),           # older, fits
            post(5, "Places to visit", old, title="Gym routine (no)"),         # older, doesn't fit
            {**post(6, "Places to visit", new), "needs_ai": True},             # not sorted yet
        ]}

    def check(self, conversations):
        self.asked += conversations
        out = []
        for c in conversations:
            text = c[-1]["content"].split("The post to decide on:")[1].split("Is it the same kind")[0]
            out.append("unsure" if "unsure" in text else "no" if "(no)" in text else "yes")
        return out

    def run_at(self, now, **kw):
        return rules.run(self.store, self.items, self.site, self.check, now=now, **kw)

    def present(self, minutes_ago):
        self.store.put_json("data/presence.json", {"at": (NOW - minutes_ago * 60) * 1000})

    def applied(self):
        return [b["post"]["id"] for op, b in self.site.calls if op == "apply"]

    def test_new_posts_wait_for_a_batch_then_only_yes_is_done(self):
        self.present(1)  # you're here: older posts wait
        self.assertEqual(self.run_at(NOW - 3600 + 600)["checked"], 0)  # new posts only 10 min old: they wait
        self.present(-rules.NEW_WAIT / 60 + 1)  # still here two hours on
        counts = self.run_at(NOW + rules.NEW_WAIT)
        self.assertEqual(self.applied(), ["ig:1"])
        self.assertEqual((counts["checked"], counts["unsure"]), (2, 1))
        # the AI saw the rule, what was said and the example post
        self.assertIn("a place to travel to", self.asked[0][-1]["content"])
        self.assertIn("Athirappilly falls", self.asked[0][-1]["content"])
        self.assertIn("add to places I want to visit", self.asked[0][-1]["content"])
        # each post is asked about once
        self.site.calls.clear()
        self.present(-2 * rules.NEW_WAIT / 60 + 1)
        self.run_at(NOW + 2 * rules.NEW_WAIT)
        self.assertEqual(self.site.calls, [])

    def test_older_posts_once_you_have_been_away(self):
        self.present(10)
        self.run_at(NOW)  # away 10 min of 30: older posts wait (new ones aren't due yet either)
        self.assertEqual(self.applied(), [])
        self.present(45)
        counts = self.run_at(NOW)
        self.assertEqual(sorted(self.applied()), ["ig:1", "ig:4"])  # new and older that fit; not 0, 2, 3, 5, 6
        self.assertIn("away", counts["reason"])
        st = self.store.get_json("data/rules_state.json")["r1"]
        self.assertEqual((st["backfill"], st["older_checked"], st["older_matched"], st["older_unsure"]), ("done", 4, 2, 1))
        self.assertNotIn("ig:6", st["seen"])  # waits until it's sorted
        # done once: nothing more until new posts come
        self.site.calls.clear()
        self.run_at(NOW + 600)
        self.assertEqual(self.site.calls, [])

    def test_away_setting_and_never(self):
        self.store.put_json("data/settings.json", {"away_minutes": 0})
        self.present(600)
        self.run_at(NOW)
        self.assertNotIn("ig:4", self.applied())
        self.store.put_json("data/settings.json", {"away_minutes": 120})
        self.run_at(NOW)
        self.assertIn("ig:4", self.applied())

    def test_something_you_did_counts_as_being_here(self):
        self.present(600)
        self.store.put_json("data/activity.json", {"events": [{"by": "you", "at": (NOW - 300) * 1000}]})
        self.run_at(NOW)
        self.assertNotIn("ig:4", self.applied())

    def test_binned_disabled_and_failed(self):
        self.present(600)
        self.store.put_json("data/bin.json", {"ids": {"ig:4": {"at": 1}}})

        class Broken(Site):
            def call(self, op, **body):
                if body["post"]["id"] == "ig:1":
                    raise RuntimeError("site down")
                return super().call(op, **body)

        broken = Broken()
        counts = rules.run(self.store, self.items, broken, self.check, now=NOW)
        self.assertEqual(counts["failed"], 1)
        self.assertEqual([b["post"]["id"] for _, b in broken.calls], [])
        # tried again next time, though older posts are done
        rules.run(self.store, self.items, self.site, self.check, now=NOW + rules.NEW_WAIT + 10)
        self.assertEqual(self.applied(), ["ig:1"])
        self.store.put_json("data/rules.json", {"rules": [{**self.rule, "enabled": False}]})
        self.assertEqual(rules.work(self.store, self.items, NOW)["pairs"], [])

    def test_a_post_binned_by_one_rule_is_left_by_the_next(self):
        second = {**self.rule, "id": "r2", "created_at": CREATED + 1, "actions": [{"type": "tag", "add": ["trip"], "remove": []}]}
        self.store.put_json("data/rules.json", {"rules": [self.rule, second]})
        self.present(600)
        self.run_at(NOW)
        rules_per_post = [(b["post"]["id"], b["rule"]) for _, b in self.site.calls]
        self.assertIn(("ig:1", "r1"), rules_per_post)
        self.assertNotIn(("ig:1", "r2"), rules_per_post)

    def test_unfinished_older_posts_continue(self):
        self.present(600)
        counts = self.run_at(NOW, deadline=time.time() - 1)
        self.assertEqual(counts["checked"], 0)
        self.assertNotEqual((self.store.get_json("data/rules_state.json") or {}).get("r1", {}).get("backfill"), "done")


if __name__ == "__main__":
    unittest.main()
