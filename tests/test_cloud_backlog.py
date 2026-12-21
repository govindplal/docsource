"""The parts of the Modal backlog job that don't need a GPU."""
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

try:
    import modal  # noqa: F401
    from cloud import sort_backlog as job
except ImportError:  # modal isn't installed: nothing to test here
    job = None


def make_video(path: Path, seconds: int = 4, sound: bool = True) -> Path:
    args = ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc=size=1280x720:rate=10:duration={seconds}"]
    if sound:
        args += ["-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", "-c:a", "aac"]
    args += ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", str(path)]
    subprocess.run(args, check=True)
    return path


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
            {"id": "x:5", "platform": "x", "status": "ok", "needs_ai": True, "text": "text only", "media": []},
            {"id": "x:6", "platform": "x", "status": "unavailable", "needs_ai": True,
             "media": [{"type": "image", "key": "media/x/3/0.jpg"}]},
        ]

    def test_selection_skips_sorted_and_waiting_posts(self):
        waiting = job.pending_ids(["ai/x_3.json", "ai/readme.txt"])
        self.assertEqual(waiting, {"x:3"})
        todo = job.select_posts(self.items(), waiting)
        self.assertEqual([it["id"] for it in todo], ["x:2", "ig:A"])  # oldest first, sorted and waiting left out
        self.assertEqual([it["id"] for it in job.select_posts(self.items(), set(), newest_first=True)], ["ig:A", "x:3", "x:2"])
        self.assertEqual(len(job.select_posts(self.items(), set(), limit=1)), 1)
        self.assertEqual(job.result_key("ig:C_4-0q"), "ai/ig_C_4-0q.json")
        self.assertEqual(job.pending_ids([job.result_key("ig:C_4-0q")]), {"ig:C_4-0q"})

    def test_prepare_video_with_sound(self):
        prep = job.prepare(self.items()[0], self.fetch, self.dir)
        self.assertNotIn("error", prep)
        self.assertEqual(len(prep["images"]), 4)
        self.assertEqual(len(prep["audios"]), 1)
        self.assertAlmostEqual(len(prep["audios"][0]) / 16000, 4, delta=0.2)
        self.assertTrue(prep["frames_only"])
        conv = job.conversation({**prep, "transcript": "first tip, second tip, third tip"})
        parts = conv[0]["content"]
        self.assertEqual([p["type"] for p in parts], ["image_url"] * 4 + ["text"])
        self.assertIn("What's said in the video", parts[-1]["text"])
        self.assertIn("4 frames from the video", parts[-1]["text"])

    def test_prepare_silent_video_and_picture(self):
        silent = job.prepare(self.items()[1], self.fetch, self.dir)
        self.assertEqual(silent["audios"], [])
        self.assertIn("Nobody speaks", job.post_prompt(silent))
        picture = job.prepare(self.items()[2], self.fetch, self.dir)
        self.assertEqual(len(picture["images"]), 1)
        self.assertFalse(picture["has_video"])

    def test_missing_media_is_an_error_not_a_blind_guess(self):
        item = {**self.items()[2], "media": [{"type": "image", "key": "media/x/9/0.jpg"}]}
        self.assertIn("error", job.prepare(item, self.fetch, self.dir))

    def test_clean_and_filler(self):
        raw = json.dumps({"title": "Five tools.", "summary": "s", "display": "content", "reason": "a list",
                          "content": "- a", "on_screen_text": "", "links": ["a.com", "a.com"], "tags": ["AI", "ai", "Tools"],
                          "kind": "nonsense"})
        ai = job.clean("```json\n" + raw + "\n```", {"transcript": "hello"})
        self.assertEqual((ai["title"], ai["display"], ai["links"], ai["tags"], ai["kind"]),
                         ("Five tools", "content", ["a.com"], ["ai", "tools"], "other"))
        self.assertEqual(ai["sorted_on"], "modal")
        self.assertIn("whisper", ai["model"])
        self.assertFalse(job.meaningful("Thank you. [Music] you"))
        self.assertTrue(job.meaningful("Here are three tools I use"))


if __name__ == "__main__":
    unittest.main()
