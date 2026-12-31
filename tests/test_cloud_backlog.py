"""The parts of the Modal backlog job that don't need a GPU, and the shared sorting rules."""
import json
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from pipeline import sorting
from pipeline.run import merge_browser_results
from pipeline.store import LocalStore

try:
    import modal  # noqa: F401
    from cloud import brain, sort_backlog as job
except ImportError:  # modal isn't installed: only the shared rules are tested
    job = None


def make_video(path: Path, seconds: int = 4, sound: bool = True) -> Path:
    args = ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc=size=1280x720:rate=10:duration={seconds}"]
    if sound:
        args += ["-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", "-c:a", "aac"]
    args += ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", str(path)]
    subprocess.run(args, check=True)
    return path


class SortingRuleTests(unittest.TestCase):
    def test_clean(self):
        raw = json.dumps({"title": "Five tools.", "summary": "s", "display": "content", "reason": "a list",
                          "content": "- a", "on_screen_text": "", "links": ["a.com", "a.com"], "tags": ["AI", "ai", "Tools"],
                          "kind": "nonsense", "category": "AI and Claude", "useful": True, "place": ""})
        ai = sorting.clean(sorting.parse_json("```json\n" + raw + "\n```"), "hello", model="m", sorted_on="modal")
        self.assertEqual((ai["title"], ai["display"], ai["links"], ai["tags"], ai["kind"], ai["category"], ai["useful"]),
                         ("Five tools", "content", ["a.com"], ["ai", "tools"], "other", "AI and Claude", True))

    def test_fun_is_never_useful_and_unknown_categories_fall_back(self):
        self.assertFalse(sorting.clean({"category": sorting.FUN, "useful": True})["useful"])
        self.assertEqual(sorting.clean({"category": "Cats"})["category"], "Other useful")

    def test_caption_is_enough(self):
        item = {"id": "ig:A"}
        self.assertFalse(sorting.caption_is_enough({"sure": False, "category": "AI and Claude"}, item))
        self.assertTrue(sorting.caption_is_enough({"sure": True, "category": sorting.FUN}, item))
        self.assertFalse(sorting.caption_is_enough({"sure": True, "category": "Food and restaurants", "place": ""}, item))
        self.assertTrue(sorting.caption_is_enough({"sure": True, "category": "Food and restaurants",
                                                   "place": "Kashi Art Cafe, Fort Kochi"}, item))

    def test_prompts(self):
        item = {"platform": "ig", "author": {"handle": "a"}, "text": "Best biryani in Kochi",
                "media": [{"type": "video", "key": "k"}]}
        p = sorting.caption_prompt(item, {"title": "Biryani spot", "transcript": "we tried"})
        self.assertIn("only have the post's words", p)
        self.assertIn("The post has 1 video.", p)
        self.assertIn("Biryani spot", p)
        self.assertIn("Just for fun", p)
        self.assertFalse(sorting.meaningful("Thank you. [Music] you"))
        self.assertTrue(sorting.meaningful("Here are three tools I use"))


@unittest.skipUnless(job and shutil.which("ffmpeg"), "needs modal and ffmpeg")
class BacklogTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.files = {
            "media/ig/A/0.mp4": make_video(self.dir / "a.mp4"),
            "media/x/2/0.mp4": make_video(self.dir / "b.mp4", sound=False),
            "media/x/3/0.jpg": self._picture(self.dir / "c.jpg"),
        }

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def _picture(self, path):
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=2000x1000", "-frames:v", "1", str(path)], check=True)
        return path

    def fetch(self, key, dest):
        shutil.copy(self.files[key], dest)

    def items(self):
        return [
            {"id": "ig:A", "platform": "ig", "status": "ok", "needs_ai": True, "saved_at": 3, "author": {"handle": "a"},
             "text": "Five tools", "media": [{"type": "video", "key": "media/ig/A/0.mp4"}]},
            {"id": "x:2", "platform": "x", "status": "ok", "needs_ai": True, "saved_at": 1,
             "media": [{"type": "video", "key": "media/x/2/0.mp4"}]},
            {"id": "x:3", "platform": "x", "status": "ok", "needs_ai": True, "saved_at": 2, "text": "A chart",
             "media": [{"type": "image", "key": "media/x/3/0.jpg"}]},
            {"id": "x:4", "platform": "x", "status": "ok", "needs_ai": False, "ai": {"display": "media"},
             "media": [{"type": "image", "key": "media/x/3/0.jpg"}]},
            {"id": "x:5", "platform": "x", "status": "ok", "needs_ai": False, "ai": None, "text": "text only", "media": []},
            {"id": "x:6", "platform": "x", "status": "unavailable", "needs_ai": True,
             "media": [{"type": "image", "key": "media/x/3/0.jpg"}]},
            {"id": "x:7", "platform": "x", "status": "ok", "needs_ai": False,
             "ai": {"display": "content", "category": "AI and Claude"}, "media": [{"type": "image", "key": "media/x/3/0.jpg"}]},
        ]

    def test_selection(self):
        waiting = job.pending_ids(["ai/x_3.json", "ai/readme.txt"])
        self.assertEqual(waiting, {"x:3"})
        groups = job.select_posts(self.items(), waiting)
        self.assertEqual([it["id"] for it in groups["sort"]], ["x:2", "ig:A"])  # oldest first, waiting left out
        self.assertEqual([it["id"] for it in groups["text"]], ["x:5"])
        self.assertEqual([it["id"] for it in groups["add"]], ["x:4"])  # sorted, no category yet; x:7 already has one
        newest = job.select_posts(self.items(), set(), newest_first=True)
        self.assertEqual([it["id"] for it in newest["sort"]], ["ig:A", "x:3", "x:2"])
        self.assertEqual(len(job.select_posts(self.items(), set(), limit=1)["sort"]), 1)
        self.assertEqual(job.pending_ids([job.result_key("ig:C_4-0q")]), {"ig:C_4-0q"})

    def test_prepare_video_with_sound(self):
        prep = job.prepare(self.items()[0], self.fetch, self.dir)
        self.assertNotIn("error", prep)
        self.assertEqual(len(prep["images"]), 4)
        self.assertEqual((list(prep["sounds"]), prep["all_heard"]), (["0"], True))
        self.assertAlmostEqual(len(prep["sounds"]["0"]) / 16000, 4, delta=0.2)
        conv = job.conversation({**prep, "transcript": "first tip, second tip, third tip"})
        parts = conv[0]["content"]
        self.assertEqual([p["type"] for p in parts], ["image_url"] * 4 + ["text"])
        self.assertIn("What's said in the video", parts[-1]["text"])
        self.assertIn("4 frames from the video", parts[-1]["text"])

    def test_prepare_silent_video_and_picture(self):
        silent = job.prepare(self.items()[1], self.fetch, self.dir)
        self.assertEqual(silent["sounds"], {"0": None})
        self.assertIn("Nobody speaks", job.conversation(silent)[0]["content"][-1]["text"])
        picture = job.prepare(self.items()[2], self.fetch, self.dir)
        self.assertEqual(len(picture["images"]), 1)
        self.assertFalse(picture["has_video"])

    def test_missing_media_is_an_error_not_a_blind_guess(self):
        item = {**self.items()[2], "media": [{"type": "image", "key": "media/x/9/0.jpg"}]}
        self.assertIn("error", job.prepare(item, self.fetch, self.dir))

    def test_a_night(self):
        """One GPU start: looks at what's new and at text made from a caption alone, listens, does the rules."""
        store = LocalStore(tempfile.mkdtemp())
        store.fetch, store.keys = self.fetch, store.list
        read = {"display": "content", "content": "From the caption", "step": "caption", "category": "AI and Claude", "useful": True, "title": "T"}
        a, silent, picture, *_ = self.items()
        picture = {**picture, "needs_ai": False, "ai": read}
        listen = {**a, "id": "ig:L", "needs_ai": False, "ai": {**read, "display": "media", "step": "media"}, "saved_at": 9}
        fun = {**a, "id": "ig:F", "needs_ai": False, "ai": {**read, "useful": False}}
        mine = {**picture, "id": "up:1", "platform": "up"}
        broken = {**picture, "id": "x:9", "needs_ai": True, "media": [{"type": "image", "key": "media/x/9/0.jpg"}]}
        items = {it["id"]: it for it in (a, silent, picture, listen, fun, mine, broken)}
        a["fetched_at"] = 2e9
        store.put_json("data/rules.json", {"rules": [{"id": "r", "enabled": True, "created_at": 1e12, "condition": "tools", "actions": [{"type": "hide"}]}]})
        store.put_json("data/settings.json", {"away_minutes": 0})
        todo = brain.night_work(store, items, set())
        self.assertEqual([it["id"] for it in todo["look"]], ["ig:A", "x:9", "x:2", "x:3"])  # new ones first
        self.assertEqual([it["id"] for it in todo["listen"]], ["ig:L"])  # not the ones it's about to look at, nor just for fun
        self.assertEqual([it["id"] for it in brain.night_work(store, items, {"x:9", "ig:L"})["look"] + brain.night_work(store, items, {"ig:L"})["listen"]],
                         ["ig:A", "x:2", "x:3"])
        applied = []

        class Site:
            def call(self, op, **body):
                applied.append((op, body["post"]["id"], body["post"]["title"]))

        def say(convs, **shape):
            if "choice" in shape:
                return ["yes"] * len(convs)
            return [json.dumps({"title": "Looked", "display": "content", "content": "From the video", "category": "Food and restaurants", "useful": True,
                                "place": "", "tags": [], "kind": "tip"})] * len(convs)
        hear = lambda sounds: [{"text": "here are three tools", "chunks": [{"timestamp": (0.0, 2.0), "text": "here are three tools"}]} for _ in sounds]
        done = brain.do_night(store, items, set(), Site(), say, hear, time.time() + 60)
        self.assertEqual((done["sorted"], done["heard"], done["bad"], done["state"]), (3, 1, ["x:9"], "done"))
        first, again = store.get_json("ai/ig_A.json"), store.get_json("ai/x_3.json")
        self.assertEqual((first["again"], first["ai"]["category"], first["ai"]["transcript"], first["ai"]["step"]),
                         (False, "Food and restaurants", "here are three tools", "media"))
        self.assertEqual((again["again"], again["ai"]["category"], again["ai"]["content"]), (True, "AI and Claude", "From the video"))  # stays where you saw it
        for name in ("ig_A", "ig_L"):
            self.assertEqual(store.get_json(f"search/segments/{name}.json")["media"], {"0": [[0.0, 2.0, "here are three tools"]]})
        self.assertEqual(store.get_json("search/segments/x_2.json")["media"], {"0": []})  # silent
        self.assertEqual(applied, [("apply", "ig:A", "Looked")])  # the rule saw it as it is now
        # The next sync takes them in; then there's nothing left to look at
        merge_browser_results(store, {i: dict(it) for i, it in items.items()})
        kept = {"x:3": {**picture, "needs_ai": False, "ai": dict(read)}, "x:7": {"id": "x:7", "needs_ai": False, "ai": {**read, "step": "media"}}}
        store.put_json("ai/x_7.json", again | {"id": "x:7"})
        merge_browser_results(store, kept)
        self.assertEqual([kept[i]["ai"]["content"] for i in ("x:3", "x:7")], ["From the video", "From the caption"])
        for key in store.list("ai/"):
            store.delete(key)
        self.assertEqual([len(v) for v in brain.night_work(store, items, set(done["bad"])).values()], [0, 0, 0, 0])

    def test_the_gpu_starts_once_a_night_and_only_for_work(self):
        store = LocalStore(tempfile.mkdtemp())
        store.keys = store.list
        store.put_json("data/index.json", {"items": self.items()})
        at = lambda hour, day=1: mock.patch.object(brain.time, "gmtime", return_value=time.struct_time((2027, 1, day, hour, 0, 0, 0, 1, 0)))
        with mock.patch.object(job, "R2", return_value=store), mock.patch.object(brain, "night") as night:
            ask = lambda: brain.rules.local()
            with at(12):
                ask()
            self.assertFalse(night.spawn.called)  # the day
            with at(20):
                ask()
            with at(21):
                ask()
            self.assertEqual(night.spawn.call_count, 1)
            with at(20, 2):
                ask()
            self.assertEqual(night.spawn.call_count, 2)
            store.put_json("data/index.json", {"items": []})
            with at(20, 3):
                ask()
            self.assertEqual(night.spawn.call_count, 2)  # nothing to do

    def test_results(self):
        raw = {"category": "Food and restaurants", "useful": True, "place": "Kashi, Fort Kochi", "display": "media",
               "title": "Cafe", "tags": ["food"], "kind": "place"}
        add = job.add_result(raw, ("category", "useful", "place"))
        self.assertEqual(add, {"category": "Food and restaurants", "useful": True, "place": "Kashi, Fort Kochi"})
        full = job.full_result(raw, "", "caption")
        self.assertEqual((full["step"], full["sorted_on"], full["model"]), ("caption", "modal", "gemma-4-26B-A4B-it"))


if __name__ == "__main__":
    unittest.main()
