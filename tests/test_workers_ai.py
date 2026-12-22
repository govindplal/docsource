"""The Workers AI backend, against a stand-in for Cloudflare's API (no network, no account)."""
import base64
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from pipeline import analyze, config


class FakeResponse:
    def __init__(self, status, body):
        self.status_code = status
        self._body = body
        self.ok = 200 <= status < 300
        self.text = json.dumps(body)

    def json(self):
        return self._body


def make_video(path: Path, seconds: int = 3, sound: bool = True) -> Path:
    args = ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc=size=640x360:rate=10:duration={seconds}"]
    if sound:
        args += ["-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", "-c:a", "aac"]
    args += ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-shortest", str(path)]
    subprocess.run(args, check=True)
    return path


@unittest.skipUnless(shutil.which("ffmpeg"), "needs ffmpeg")
class WorkersAITests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.patches = [
            mock.patch.object(config, "CF_AI_TOKEN", "test-token"),
            mock.patch.object(config, "CF_ACCOUNT_ID", "acct"),
            mock.patch.object(config, "GEMINI_API_KEY", None),
        ]
        for p in self.patches:
            p.start()
        analyze._exhausted[0] = False
        analyze._paused_until[0] = 0.0
        self.calls = []
        self.sure = False

    def tearDown(self):
        for p in self.patches:
            p.stop()
        analyze._exhausted[0] = False
        shutil.rmtree(self.dir, ignore_errors=True)

    def fake_post(self, url, headers=None, json=None, timeout=None):
        self.calls.append((url, json))
        if "whisper" in url:
            return FakeResponse(200, {"success": True, "result": {
                "text": "Five tools you need", "transcription_info": {"language": "en"}}})
        answer = {"display": "content", "reason": "a list", "title": "Five tools.", "summary": "s",
                  "content": "- a\n- b", "on_screen_text": "", "links": ["a.com"], "tags": ["Tools", "AI"], "kind": "tools",
                  "category": "AI and Claude", "useful": True, "place": "", "sure": self.sure}
        return FakeResponse(200, {"success": True, "result": {"choices": [{"message": {"content": "```json\n" + __import__("json").dumps(answer) + "\n```"}}]}})

    def item(self):
        return {"id": "x:1", "platform": "x", "author": {"handle": "someone"}, "text": "Tools I use"}

    def test_video_post(self):
        self.assertEqual(analyze.backend(), "workers")
        video = make_video(self.dir / "v.mp4")
        with mock.patch.object(analyze.requests, "post", self.fake_post):
            result = analyze.analyze(self.item(), [(video, "video")], self.dir)
        speech = [c for c in self.calls if "whisper" in c[0]]
        vision = [c for c in self.calls if "gemma" in c[0]]
        self.assertEqual(len(speech), 1)
        self.assertTrue(base64.b64decode(speech[0][1]["audio"]))
        self.assertEqual(len(vision), 2)  # the caption alone, then a proper look
        first = vision[0][1]["messages"][0]["content"][0]
        self.assertEqual(first["type"], "text")
        self.assertIn("only have the post's words", first["text"])
        payload = vision[1][1]
        parts = payload["messages"][0]["content"]
        self.assertEqual(parts[-1]["type"], "text")
        self.assertIn("Five tools you need", parts[-1]["text"])
        images = [p for p in parts if p["type"] == "image_url"]
        self.assertTrue(1 <= len(images) <= 4)
        self.assertTrue(images[0]["image_url"]["url"].startswith("data:image/jpeg;base64,"))
        self.assertEqual(payload["response_format"]["type"], "json_schema")
        self.assertNotIn("transcript", payload["response_format"]["json_schema"]["schema"]["properties"])
        self.assertIn("category", payload["response_format"]["json_schema"]["schema"]["properties"])
        self.assertEqual(result["display"], "content")
        self.assertEqual(result["category"], "AI and Claude")
        self.assertEqual(result["step"], "media")
        self.assertEqual(result["title"], "Five tools")
        self.assertEqual(result["transcript"], "Five tools you need")
        self.assertEqual(result["tags"], ["tools", "ai"])
        self.assertIn("gemma", result["model"])

    def test_clear_caption_needs_no_look(self):
        self.sure = True
        video = make_video(self.dir / "v.mp4")
        with mock.patch.object(analyze.requests, "post", self.fake_post):
            result = analyze.analyze(self.item(), [(video, "video")], self.dir)
        self.assertEqual(len(self.calls), 1)  # no speech, no frames
        self.assertEqual(result["step"], "caption")

    def test_silent_video_skips_speech(self):
        video = make_video(self.dir / "silent.mp4", sound=False)
        with mock.patch.object(analyze.requests, "post", self.fake_post):
            result = analyze.analyze(self.item(), [(video, "video")], self.dir)
        self.assertFalse([c for c in self.calls if "whisper" in c[0]])
        self.assertEqual(result["transcript"], "")

    def test_daily_allowance_stops_everything(self):
        video = make_video(self.dir / "v.mp4")

        def used_up(url, headers=None, json=None, timeout=None):
            self.calls.append(url)
            return FakeResponse(429, {"success": False, "errors": [{"code": 4006, "message":
                "you have used up your daily free allocation of 10,000 neurons"}]})

        with mock.patch.object(analyze.requests, "post", used_up):
            with self.assertRaises(analyze.RateLimited):
                analyze.analyze(self.item(), [(video, "video")], self.dir)
            self.assertTrue(analyze.exhausted())
            self.assertTrue(analyze.paused())
            calls = len(self.calls)
            with self.assertRaises(analyze.RateLimited):
                analyze.analyze(self.item(), [(video, "video")], self.dir)
            self.assertEqual(len(self.calls), calls)  # no more requests once it's used up


class SiteRouteTests(unittest.TestCase):
    """Without CF_AI_TOKEN, the sync uses Workers AI through the site's own endpoint."""

    def test_site_route(self):
        calls = []

        def fake_post(url, headers=None, json=None, timeout=None):
            calls.append((url, headers, json))
            return FakeResponse(200, {"success": True, "result": {"text": "hi"}})

        with mock.patch.object(config, "CF_AI_TOKEN", None), \
             mock.patch.object(config, "SITE_URL", "https://example.pages.dev"), \
             mock.patch.object(config, "R2_ACCOUNT_ID", "a"), mock.patch.object(config, "R2_ACCESS_KEY_ID", "k"), \
             mock.patch.object(config, "LOCAL_STORE", None), \
             mock.patch.object(analyze, "_site_proof", lambda: "f" * 64), \
             mock.patch.object(analyze.requests, "post", fake_post):
            analyze._exhausted[0] = False
            self.assertEqual(analyze.backend(), "site")
            self.assertEqual(analyze._wa_run(config.CF_SPEECH_MODEL, {"audio": "x"}), {"text": "hi"})
            self.assertEqual(analyze._wa_run(config.CF_VISION_MODEL, {"messages": []}), {"text": "hi"})
        self.assertEqual(calls[0][0], "https://example.pages.dev/api/sort-ai")
        self.assertEqual(calls[0][1], {"x-docsource-key": "f" * 64})
        self.assertEqual(calls[0][2], {"model": "speech", "input": {"audio": "x"}})
        self.assertEqual(calls[1][2]["model"], "vision")


if __name__ == "__main__":
    unittest.main()
