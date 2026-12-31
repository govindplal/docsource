"""The search index step: what each post gets, frames, and what's sent to the site."""
import base64
import struct
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

from pipeline import search
from pipeline.store import LocalStore

try:
    import modal  # noqa: F401
    from cloud import sort_backlog as job
except ImportError:
    job = None


def scenes_video(path: Path, seconds: int = 24) -> Path:
    """Three very different scenes, 8 seconds each, with a tone."""
    parts = []
    for n, colour in enumerate(("red", "blue", "green")):
        p = path.parent / f"scene{n}.mp4"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"color=c={colour}:size=640x360:rate=10:duration={seconds // 3}",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", str(p)], check=True)
        parts.append(p)
    listing = path.parent / "list.txt"
    listing.write_text("".join(f"file '{p}'\n" for p in parts))
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(listing), "-c", "copy", str(path)], check=True)
    return path


def fake_vector(seed: int) -> str:
    values = [((seed * 31 + k * 7) % 97) / 97 - 0.5 for k in range(search.FULL_DIMS)]
    return base64.b64encode(struct.pack(f"<{len(values)}f", *values)).decode()


class FakeSite:
    """Stands in for /api/search-sync and records what the index step sends."""

    def __init__(self, vectors=True):
        self.calls = []
        self.vectors = vectors
        self.used_up = False
        self.embedded = []

    def call(self, op, **body):
        self.calls.append((op, body))
        if op == "status":
            return {"success": True, "db": True, "vectors": self.vectors, "ai": True}
        return {"success": True}

    def embed(self, inputs):
        self.embedded += inputs
        return [fake_vector(len(self.embedded) + k) for k in range(len(inputs))]

    def ops(self, name):
        return [body for op, body in self.calls if op == name]


def post(i, **extra):
    base = {"id": i, "platform": i.split(":")[0], "status": "ok", "saved_at": 100, "text": f"caption of {i}",
            "media": [], "ai": {"title": f"Title {i}", "summary": "summary", "display": "media", "useful": True,
                                "category": "Design and UI", "on_screen_text": "", "transcript": ""}}
    base.update(extra)
    return base


class RuleTests(unittest.TestCase):
    def test_frame_count(self):
        self.assertEqual(search.frame_count(2), 1)
        self.assertEqual(search.frame_count(13), 2)
        self.assertEqual(search.frame_count(51), 8)
        self.assertEqual(search.frame_count(600), 16)

    def test_pick_times(self):
        times = search.pick_times(24, [8.0, 16.0], 4)
        self.assertEqual(len(times), 4)
        self.assertIn(8.3, times)  # just after a scene change
        self.assertTrue(all(0 < t < 24 for t in times))

    def test_windows(self):
        segs = [[0, 4, "one"], [5, 9, "two"], [31, 35, "three"], [-1, -1, "untimed"]]
        self.assertEqual(search.windows(segs), [(0.0, "one two"), (None, "untimed"), (31.0, "three")])

    def test_visibility_and_plan(self):
        st = {"keep": {"ig:K": True, "ig:H": False}, "overrides": {"ig:T": "content"}, "not_saved": {"ig:N"},
              "deleted": set()}
        fun = post("ig:F", ai={"useful": False})
        self.assertFalse(search.is_visible(fun, st))
        self.assertTrue(search.is_visible(post("ig:K", ai={"useful": False}), st))
        self.assertFalse(search.is_visible(post("ig:H"), st))
        self.assertFalse(search.is_visible(post("ig:N"), st))
        media = [{"type": "image", "key": "media/ig/A/0.jpg", "thumb": "media/ig/A/0.thumb.jpg"},
                 {"type": "video", "key": "media/ig/A/1.mp4"}]
        plan = search.plan_vectors(post("ig:A", media=media), st)
        self.assertEqual([p[0] for p in plan], ["p", "i0", "v1"])
        self.assertEqual(plan[1][2], "media/ig/A/0.thumb.jpg")
        # Turned into text: one vector for its words only
        self.assertEqual(search.plan_vectors(post("ig:T", media=media), st), [("p", "text", "")])

    def test_passages(self):
        it = post("ig:A", ai={"title": "T", "summary": "S", "on_screen_text": "SALE", "transcript": "hello there"})
        rows = search.passages(it, None)
        self.assertEqual([r[0] for r in rows], ["caption", "notes", "screen", "said"])
        self.assertIsNone(rows[-1][2])
        timed = search.passages(it, {"media": {"0": [[3.2, 6, "hello"], [7, 9, "there"]]}})
        self.assertEqual(timed[-1], ["said", "0", 3.2, "hello there"])

    def test_vectors(self):
        full = search.decode(fake_vector(3))
        self.assertEqual(len(full), 768)
        short = search.shorten(full)
        self.assertEqual(len(short), 256)
        self.assertAlmostEqual(sum(v * v for v in short), 1.0, places=3)


class IndexTests(unittest.TestCase):
    def setUp(self):
        self.store = LocalStore(tempfile.mkdtemp())

    def test_first_run_then_changes(self):
        work = Path(tempfile.mkdtemp())
        video = scenes_video(work / "v.mp4")
        self.store.put_file("media/ig/V/0.mp4", video)
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=yellow:size=800x600", "-frames:v", "1",
                        str(work / "p.jpg")], check=True)
        self.store.put_file("media/ig/P/0.jpg", work / "p.jpg")
        items = {
            "ig:V": post("ig:V", media=[{"type": "video", "key": "media/ig/V/0.mp4", "duration": 24}]),
            "ig:P": post("ig:P", media=[{"type": "image", "key": "media/ig/P/0.jpg"}]),
            "x:1": post("x:1", media=[], ai={"category": "Jobs and career", "useful": True}),
            "ig:F": post("ig:F", ai={"title": "A dance", "useful": False}),
        }
        self.store.put_json("search/segments/ig_V.json", {"media": {"0": [[2.0, 5.0, "brown notebook on the desk"]]}})
        site = FakeSite()
        counts = search.index(self.store, items, time.time() + 300, proof=lambda: "k", site=site)
        self.assertEqual(counts["failed"], 0)
        # Words for every post, hidden ones too, with the second something is said at
        sent = {p["id"]: p for body in site.ops("words") for p in body["posts"]}
        self.assertEqual(set(sent), {"ig:V", "ig:P", "x:1", "ig:F"})
        self.assertIn(["said", "0", 2.0, "brown notebook on the desk"], sent["ig:V"]["passages"])
        # Vectors only for the library: the video gets frames, the picture one vector, the fun post none
        ids = [v["id"] for body in site.ops("vectors") for v in body["upsert"]]
        self.assertIn("ig:V#p", ids)
        self.assertIn("ig:P#i0", ids)
        self.assertIn("x:1#p", ids)
        self.assertFalse(any(i.startswith("ig:F") for i in ids))
        frames = [i for i in ids if i.startswith("ig:V#f0@")]
        self.assertTrue(2 <= len(frames) <= 4, frames)  # three scenes, near-duplicates dropped
        self.assertTrue(all(len(v["values"]) == 256 for body in site.ops("vectors") for v in body["upsert"]))
        spaces = {v["id"]: v["namespace"] for body in site.ops("vectors") for v in body["upsert"]}
        self.assertEqual((spaces["ig:V#p"], spaces["ig:P#i0"], spaces[frames[0]]), ("about", "looks", "looks"))
        t = frames[0].split("@")[1]
        self.assertIsNotNone(self.store.get_bytes(f"media/ig/V/frames/0_{t}.jpg"))
        self.assertIn("ig:V", self.store.get_json("search/state.json")["posts"])
        status = self.store.get_json("search/status.json")
        self.assertEqual((status["library"], status["with_vectors"]), (3, 3))

        # Every post gets a short description for the reranker, hidden ones too
        about = {p["id"]: p["about"] for body in site.ops("about") for p in body["posts"]}
        self.assertEqual(set(about), {"ig:V", "ig:P", "x:1", "ig:F"})
        self.assertIn("Title ig:V", about["ig:V"])
        self.assertIn("brown notebook", about["ig:V"])
        self.assertTrue(all(len(t) <= 1200 for t in about.values()))

        # A second run with nothing changed does nothing
        again = FakeSite()
        search.index(self.store, items, time.time() + 300, proof=lambda: "k", site=again)
        self.assertEqual(again.ops("words") + again.ops("vectors") + again.ops("about"), [])

        # Hiding a post drops its vectors (its words stay); deleting one forgets everything
        self.store.put_json("data/keep.json", {"ig:P": False})
        self.store.put_json("data/deleted.json", {"ids": ["x:1"]})
        third = FakeSite()
        search.index(self.store, items, time.time() + 300, proof=lambda: "k", site=third)
        self.assertIn("ig:P#i0", [d for body in third.ops("vectors") for d in body["delete"]])
        self.assertEqual(third.ops("forget")[0]["ids"], ["x:1"])
        self.assertIn("x:1#p", third.ops("forget")[0]["vectors"])
        self.assertEqual(third.embedded, [])  # nothing embedded again

        # Shown as text instead of media: frames go, the post vector is reused
        self.store.put_json("data/overrides.json", {"ig:V": "content"})
        fourth = FakeSite()
        search.index(self.store, items, time.time() + 300, proof=lambda: "k", site=fourth)
        deleted = [d for body in fourth.ops("vectors") for d in body["delete"]]
        self.assertTrue(all(d in deleted for d in frames))
        self.assertEqual(fourth.embedded, [])

    def test_words_only_without_vector_index(self):
        items = {"x:1": post("x:1")}
        site = FakeSite(vectors=False)
        search.index(self.store, items, time.time() + 60, proof=lambda: "k", site=site)
        self.assertEqual(len(site.ops("words")), 1)
        self.assertEqual(site.ops("vectors"), [])
        # Once the index exists, the vectors follow without sending the words again
        later = FakeSite()
        search.index(self.store, items, time.time() + 60, proof=lambda: "k", site=later)
        self.assertEqual(later.ops("words"), [])
        self.assertEqual([v["id"] for v in later.ops("vectors")[0]["upsert"]], ["x:1#p"])

    def test_transcribes_library_videos_without_segments(self):
        work = Path(tempfile.mkdtemp())
        self.store.put_file("media/ig/V/0.mp4", scenes_video(work / "v.mp4", 6))
        items = {"ig:V": post("ig:V", media=[{"type": "video", "key": "media/ig/V/0.mp4"}])}
        heard = []

        def transcribe(video, workdir):
            heard.append(video.name)
            return [[1.0, 2.0, "hello"]]

        site = FakeSite()
        counts = search.index(self.store, items, time.time() + 60, proof=lambda: "k", transcribe=transcribe, site=site)
        self.assertEqual(heard, ["0.mp4"])
        self.assertEqual(counts["transcribed"], 1)
        self.assertEqual(self.store.get_json("search/segments/ig_V.json")["media"], {"0": [[1.0, 2.0, "hello"]]})
        sent = site.ops("words")[0]["posts"][0]["passages"]
        self.assertIn(["said", "0", 1.0, "hello"], sent)

    def test_media_in_the_bin_is_left_alone(self):
        ai = {"title": "T", "display": "content", "content": "Notes", "step": "media", "useful": True}
        video = [{"type": "video", "key": "media/ig/V/0.mp4"}]
        items = {"ig:V": post("ig:V", ai=ai, media=video), "ig:gone": post("ig:gone", ai=ai, media=[{"type": "video"}]),
                 "ig:read": post("ig:read", ai={**ai, "step": "caption"}, media=video), "ig:none": post("ig:none", ai={**ai, "content": ""}, media=video),
                 "ig:mine": post("ig:mine", ai=ai, media=video), "up:1": post("up:1", ai=ai, media=video), "x:1": post("x:1")}
        self.store.put_json("data/overrides.json", {"ig:mine": "media"})
        heard, site = [], FakeSite(vectors=False)
        search.index(self.store, items, time.time() + 60, proof=lambda: "k", transcribe=lambda v, w: heard.append(v) or [], site=site)
        cards = {p["id"]: p["card"] for body in site.ops("about") for p in body["posts"]}
        self.assertEqual({i for i, c in cards.items() if c.get("text_only")}, {"ig:V", "ig:gone"})
        self.assertEqual(len(heard), 4)  # the four whose video still counts


@unittest.skipIf(job is None, "modal isn't installed")
class TranscribeJobTests(unittest.TestCase):
    def test_choice(self):
        video = [{"type": "video", "key": "k.mp4"}]
        items = [post("ig:A", media=video, saved_at=1), post("ig:B", media=video, saved_at=2),
                 post("ig:F", media=video, ai={"useful": False}), post("ig:D", media=video),
                 post("ig:I", media=[{"type": "image", "key": "k.jpg"}]), post("ig:S", media=video)]
        site = {"keep": {}, "overrides": {}, "not_saved": set(), "deleted": {"ig:D"}}
        todo = job.videos_to_transcribe(items, site, {"search/segments/ig_S.json"})
        self.assertEqual([it["id"] for it in todo], ["ig:B", "ig:A"])

    def test_segments_from(self):
        chunks = [{"timestamp": (0.0, 3.5), "text": " Hi "}, {"timestamp": (3.5, None), "text": "there"},
                  {"timestamp": (None, None), "text": "x"}]
        self.assertEqual(job.segments_from(chunks), [[0.0, 3.5, "Hi"], [3.5, 3.5, "there"]])


if __name__ == "__main__":
    unittest.main()
