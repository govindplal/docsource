"""What the sync reads of your repositories, without GitHub."""
import time
import unittest
from datetime import datetime, timezone

from pipeline.code import commits

iso = lambda days: datetime.fromtimestamp(time.time() - days * 86400, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Answer:
    def __init__(self, data, ok=True):
        self.ok, self.data = ok, data

    def json(self):
        return self.data


class Code(unittest.TestCase):
    def test_latest_first_and_only_your_own(self):
        commit = lambda text, days: {"commit": {"message": text, "committer": {"date": iso(days)}}}
        asked = []

        def get(url, params, headers, timeout):
            asked.append(url)
            if url.endswith("/repos"):
                repo = lambda name, days, **more: {"name": name, "full_name": f"me/{name}", "pushed_at": iso(days), **more}
                return Answer([repo("new", 0), repo("empty", 1), repo("theirs", 1, fork=True), repo("hidden", 1, private=True), repo("old", 40)])
            if "/me/new/" in url:
                return Answer([commit("Older", 3), commit("Newest\n\nlong story", 1)])
            return Answer({"message": "Git Repository is empty."}, ok=False)

        got = commits("me", None, get)
        self.assertEqual([c["message"] for c in got], ["Newest", "Older"])
        self.assertEqual(got[0]["repo"], "new")
        self.assertFalse([u for u in asked if "theirs" in u or "hidden" in u or "/old/" in u])


if __name__ == "__main__":
    unittest.main()
