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

    def test_loops_are_not_speech(self):
        said = "First, open the file. Then, write one test for it."
        self.assertEqual(sorting.spoken(said), said)
        self.assertEqual(sorting.spoken(said + " la la la la la la"), said + " la")
        self.assertEqual(sorting.spoken("Now about IT careers. " + "அல்லுங்கள் ஜூனியே " * 30 + "IT-ODIT" + "-E" * 90), "")
        self.assertEqual(sorting.spoken_segments([[0.0, 9.0, said], [9.0, 12.0, "no no no no no "]]), [[0.0, 9.0, said], [9.0, 12.0, "no "]])
        self.assertEqual(sorting.spoken_segments([[0.0, 9.0, "so it is so it is so it is so it is so it is "]]), [])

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

    def test_more_pictures_than_before(self):
        pictures = lambda n: {"id": "ig:P", "media": [{"type": "image", "key": "media/x/3/0.jpg"}] * n}
        self.assertEqual([len(job.prepare(pictures(n), self.fetch, self.dir)["images"]) for n in (1, 7, 12)], [1, 7, 10])

    def test_what_waits_and_working_through_it(self):
        """Flagged posts are watched. Older ones are asked about once more, and watched when the caption isn't enough."""
        store = LocalStore(tempfile.mkdtemp())
        store.fetch, store.keys = self.fetch, store.list
        old = {"display": "content", "content": "From the caption", "step": "caption", "category": "AI and Claude", "useful": True, "title": "T", "prompt": "sort-2"}
        a, silent, picture, *_ = self.items()
        a = {**a, "ai": {"title": "Five tools"}, "fetched_at": 2e9}
        picture = {**picture, "needs_ai": False}
        full, thin = {**picture, "id": "x:F", "text": "says it all", "ai": old}, {**picture, "id": "x:T", "text": "swipe", "ai": old}
        unread = {**silent, "text": "says it all", "ai": None}
        seen = {**old, "step": "media"}
        many = {**picture, "id": "ig:M", "ai": seen, "media": picture["media"] * 7}
        loops = {**picture, "id": "ig:L", "ai": {**seen, "transcript": "and so and so and so and so and so and so"}}
        left = [{**picture, "id": "x:S", "ai": seen}, {**picture, "id": "x:N", "ai": {**old, "prompt": sorting.PROMPT_VERSION}},
                {**picture, "id": "ig:H", "ai": {**old, "useful": False}}, {**many, "id": "ig:N", "ai": {**seen, "prompt": sorting.PROMPT_VERSION}}]
        broken = {**picture, "id": "x:9", "needs_ai": True, "ai": {}, "platform": "up", "media": [{"type": "image", "key": "media/x/9/0.jpg"}]}
        items = {it["id"]: it for it in (a, unread, full, thin, many, loops, broken, *left)}
        store.put_json("data/rules.json", {"rules": [{"id": "r", "enabled": True, "created_at": 1e12, "condition": "tools", "actions": [{"type": "hide"}]}]})
        store.put_json("data/settings.json", {"away_minutes": 0})
        ids = lambda todo: ({it["id"] for it in todo["look"]}, {it["id"] for it in todo["read"]})
        self.assertEqual(ids(brain.waiting(store, items, set())), ({"ig:A", "ig:M", "ig:L", "x:9"}, {"x:2", "x:F", "x:T"}))
        self.assertEqual(ids(brain.waiting(store, items, {"x:9", "x:T"})), ({"ig:A", "ig:M", "ig:L"}, {"x:2", "x:F"}))
        applied = []

        class Site:
            def call(self, op, **body):
                applied.append((op, body["post"]["id"], body["post"]["title"]))

        def say(convs, **shape):
            if "choice" in shape:
                return ["yes"] * len(convs)
            words = [c[0]["content"] if isinstance(c[0]["content"], str) else "" for c in convs]
            return [json.dumps({"title": "Read" if w else "Watched", "display": "content", "content": "All of it", "category": "Food and restaurants", "useful": True,
                                "place": "Kashi", "tags": [], "kind": "tip", "sure": "says it all" in w}) for w in words]
        hear = lambda sounds: [{"text": "here are three tools", "chunks": [{"timestamp": (0.0, 2.0), "text": "here are three tools"}]} for _ in sounds]
        done = brain.work_through(store, items, set(), Site(), say, hear, time.time() + 60)
        self.assertEqual((done["total"], done["sorted"], done["watched"], done["bad"], done["state"]), (7, 6, 4, ["x:9"], "done"))
        got = lambda name: store.get_json(f"ai/{name}.json")
        told = lambda name: (got(name)["again"], got(name)["ai"]["title"], got(name)["ai"]["category"], got(name)["ai"]["step"], got(name)["ai"]["prompt"])
        self.assertEqual(told("ig_A"), (False, "Watched", "Food and restaurants", "media", sorting.PROMPT_VERSION))
        self.assertEqual(told("x_2"), (False, "Read", "Food and restaurants", "caption", sorting.PROMPT_VERSION))  # not watched: the caption said it all
        self.assertEqual(told("x_F"), (True, "T", "AI and Claude", "caption", sorting.PROMPT_VERSION))  # as it was
        self.assertEqual(told("x_T"), (True, "Watched", "AI and Claude", "media", sorting.PROMPT_VERSION))  # stays where you saw it
        self.assertEqual(got("ig_A")["ai"]["transcript"], "here are three tools")
        self.assertEqual(store.get_json("search/segments/ig_A.json")["media"], {"0": [[0.0, 2.0, "here are three tools"]]})
        self.assertEqual(applied, [("apply", "ig:A", "Watched")])  # the rule saw it as it is now
        # The next sync takes them in; then nothing waits
        fresh = {i: dict(it) for i, it in items.items()}
        merge_browser_results(store, fresh)
        self.assertEqual((fresh["ig:M"]["ai"]["content"], fresh["ig:A"]["needs_ai"]), ("All of it", False))
        # One that can't be saved doesn't stop the others, and isn't given up on
        put, two = store.put_json, {i: {**thin, "id": i, "ai": old} for i in ("x:G", "x:H")}
        store.put_json = lambda key, data: 1 / 0 if key == "ai/x_G.json" else put(key, data)
        again = brain.work_through(store, two, set(), Site(), say, hear, time.time() + 60)
        store.put_json = put
        self.assertEqual((again["total"], again["sorted"], again["bad"]), (2, 1, []))
        self.assertEqual(ids(brain.waiting(store, two, set())), (set(), {"x:G"}))
        for key in store.list("ai/"):
            store.delete(key)
        self.assertEqual([len(v) for v in brain.waiting(store, fresh, set(done["bad"])).values()], [0, 0, 0, 0])

    def test_when_the_gpu_starts(self):
        now, hour = 1e9, 3600
        posts = lambda n, age: {"look": [{"id": f"x:{i}", "fetched_at": now - age * hour} for i in range(n)], "read": [], "rules": [], "backfill": []}
        ran = lambda ago, **k: {"started": now - ago * hour, "finished": now - ago * hour + 300, "ok": True, **k}
        for why, want, todo, last in [
            ("nothing waits", False, posts(0, 9), {}),
            ("enough", True, posts(brain.BATCH, 0), ran(1)),
            ("one short, and still coming in", False, posts(brain.BATCH - 1, 1), ran(9)),
            ("a few, nothing new for hours", True, posts(2, 5), ran(9)),
            ("a few, but it has only just run", False, posts(2, 5), ran(1)),
            ("it's at it", False, posts(99, 5), ran(0.5, finished=None)),
            ("it was cut off", True, posts(99, 5), ran(2, finished=None)),
            ("it failed", False, posts(99, 5), ran(1, ok=False)),
            ("it failed hours ago", True, posts(99, 5), ran(5, ok=False)),
        ]:
            self.assertEqual(brain.time_to_start(todo, last, now), want, why)

    def test_the_sync_asks_and_it_starts_once(self):
        store = LocalStore(tempfile.mkdtemp())
        store.keys = store.list
        store.put_json("data/index.json", {"items": self.items()})
        with mock.patch.object(job, "R2", return_value=store), mock.patch.object(brain, "watch") as watch:
            brain.rules.local()
            brain.rules.local()
            self.assertEqual(watch.spawn.call_count, 1)

    def test_results(self):
        raw = {"category": "Food and restaurants", "useful": True, "place": "Kashi, Fort Kochi", "display": "media",
               "title": "Cafe", "tags": ["food"], "kind": "place"}
        add = job.add_result(raw, ("category", "useful", "place"))
        self.assertEqual(add, {"category": "Food and restaurants", "useful": True, "place": "Kashi, Fort Kochi"})
        full = job.full_result(raw, "", "caption")
        self.assertEqual((full["step"], full["sorted_on"], full["model"]), ("caption", "modal", "gemma-4-26B-A4B-it"))


if __name__ == "__main__":
    unittest.main()
