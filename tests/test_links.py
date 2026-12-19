import io
import json
import unittest
import zipfile

from pipeline.links import extract

IG_EXPORT = {
    "saved_saved_media": [
        {"title": "natgeo", "string_map_data": {"Saved on": {
            "href": "https://www.instagram.com/reel/DPPHHjlkTgr/", "timestamp": 1766000000}}},
        {"title": "nasa", "string_map_data": {"Saved on": {
            "href": "https://www.instagram.com/p/DgqSvVqn29N/", "timestamp": 1765000000}}},
    ]
}


class LinkTests(unittest.TestCase):
    def test_plain_text_keeps_order_and_dedupes(self):
        text = (
            "https://x.com/SpaceX/status/2083335902705934423\n"
            "https://www.instagram.com/reel/DhBKaFJpZRz/?igsh=abc\n"
            "https://twitter.com/jack/status/20\n"
            "https://x.com/SpaceX/status/2083335902705934423?s=20\n"
            "https://vxtwitter.com/a/status/123456\n"
            "https://www.instagram.com/reels/audio/123456789/\n"
        )
        links = extract("links.txt", text.encode())
        self.assertEqual([l.key for l in links],
                         ["x:2083335902705934423", "ig:DhBKaFJpZRz", "x:20", "x:123456"])
        self.assertTrue(links[0].saved_at > links[1].saved_at)

    def test_instagram_export_json_keeps_saved_dates(self):
        links = extract("saved_posts.json", json.dumps(IG_EXPORT).encode())
        self.assertEqual([(l.key, l.saved_at) for l in links],
                         [("ig:DPPHHjlkTgr", 1766000000), ("ig:DgqSvVqn29N", 1765000000)])

    def test_instagram_zip_reads_only_saved_files(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("your_instagram_activity/saved/saved_posts.json", json.dumps(IG_EXPORT))
            zf.writestr("your_instagram_activity/likes/liked_posts.json",
                        json.dumps({"x": "https://www.instagram.com/p/LIKEDONE1/"}))
        links = extract("export.zip", buf.getvalue())
        self.assertEqual({l.key for l in links}, {"ig:DPPHHjlkTgr", "ig:DgqSvVqn29N"})

    def test_jsonl_from_extensions(self):
        data = "\n".join(json.dumps({"url": f"https://x.com/u/status/{i}"}) for i in (111111, 222222))
        self.assertEqual([l.key for l in extract("b.jsonl", data.encode())], ["x:111111", "x:222222"])


if __name__ == "__main__":
    unittest.main()
