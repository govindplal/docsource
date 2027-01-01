"""Results waiting in ai/ (from the laptop page or the Modal job) merge into the library safely."""
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from pipeline import analyze, run
from pipeline.links import Link
from pipeline.run import merge_browser_results, purge_deleted, purge_media, say_kept_as_text, update_not_saved
from pipeline.store import LocalStore


class MergeTests(unittest.TestCase):
    def test_merge(self):
        store = LocalStore(tempfile.mkdtemp())
        items = {
            "ig:A": {"id": "ig:A", "needs_ai": True, "ai": None},
            "ig:B": {"id": "ig:B", "needs_ai": False, "ai": {"display": "content", "title": "Laptop title", "tags": ["x"]}},
            "x:1": {"id": "x:1", "needs_ai": False, "ai": None},
            "ig:C": {"id": "ig:C", "needs_ai": False, "ai": {"display": "media", "title": "Already sorted"}},
        }
        store.put_json("ai/ig_A.json", {"id": "ig:A", "ai": {"display": "media", "title": "New"}})
        store.put_json("ai/ig_B.json", {"id": "ig:B", "add": {"category": "AI and Claude", "useful": True,
                                                              "title": "Other title", "tags": ["y"]}})
        store.put_json("ai/x_1.json", {"id": "x:1", "add": {"category": "Jobs and career", "useful": False}})
        store.put_json("ai/ig_C.json", {"id": "ig:C", "ai": {"display": "content", "title": "Would overwrite"}})
        keys, applied = merge_browser_results(store, items)
        self.assertEqual(len(keys), 4)
        self.assertEqual(applied, 3)
        self.assertEqual(items["ig:A"]["ai"]["title"], "New")
        self.assertFalse(items["ig:A"]["needs_ai"])
        # The laptop's choices stay; only missing fields are filled
        self.assertEqual(items["ig:B"]["ai"]["display"], "content")
        self.assertEqual(items["ig:B"]["ai"]["title"], "Laptop title")
        self.assertEqual(items["ig:B"]["ai"]["tags"], ["x"])
        self.assertEqual(items["ig:B"]["ai"]["category"], "AI and Claude")
        self.assertIs(items["x:1"]["ai"]["useful"], False)
        self.assertEqual(items["ig:C"]["ai"]["title"], "Already sorted")  # never overwritten


    def test_not_saved(self):
        store = LocalStore(tempfile.mkdtemp())
        items = {f"ig:P{i:03d}": {"id": f"ig:P{i:03d}", "status": "ok", "saved_at": 100} for i in range(10)}
        items["ig:NEW"] = {"id": "ig:NEW", "status": "ok", "saved_at": 999}  # saved after the list was made
        items["x:1"] = {"id": "x:1", "status": "ok", "saved_at": 100}
        store.put_json("data/saved_list_ig.json", {"ids": [f"P{i:03d}" for i in range(8)], "at": 500})
        self.assertEqual(update_not_saved(store, items), 2)
        self.assertEqual(sorted(store.get_json("data/not_saved.json")["ids"]), ["ig:P008", "ig:P009"])
        # A list far shorter than the library is ignored
        store.put_json("data/saved_list_ig.json", {"ids": ["P000"], "at": 500})
        self.assertEqual(update_not_saved(store, items), 0)
        self.assertEqual(store.get_json("data/not_saved.json")["ids"], [])


    def test_purge_deleted(self):
        store = LocalStore(tempfile.mkdtemp())
        store.put_bytes("media/ig/A/0.mp4", b"v")
        store.put_bytes("media/ig/A/0.poster.jpg", b"p")
        store.put_bytes("media/ig/B/0.jpg", b"i")
        store.put_json("data/deleted.json", {"ids": ["ig:A", "x:9"]})
        items = {"ig:A": {"id": "ig:A"}, "ig:B": {"id": "ig:B"}}
        queue = [Link("x", "9"), Link("ig", "C")]
        gone = purge_deleted(store, items, queue)
        self.assertEqual(gone, {"ig:A", "x:9"})
        self.assertEqual(list(items), ["ig:B"])
        self.assertEqual([l.key for l in queue], ["ig:C"])
        self.assertEqual(store.list("media/ig/A/"), [])
        self.assertEqual(store.list("media/ig/B/"), ["media/ig/B/0.jpg"])

    def test_purge_media_keeps_the_text(self):
        store = LocalStore(tempfile.mkdtemp())
        for key in ("ig/A/0.mp4", "ig/A/0.poster.jpg", "ig/A/frames/0_3.0.jpg", "ig/A/q0.jpg", "ig/AB/0.jpg", "up/U/0.jpg"):
            store.put_bytes("media/" + key, b"x")
        store.put_json("data/deleted.json", {"ids": [], "media": ["ig:A", "up:U", "ig:gone"]})
        items = {"ig:A": {"id": "ig:A", "ai": {"content": "Notes"}, "media": [
                     {"type": "video", "duration": 9, "key": "media/ig/A/0.mp4", "poster": "media/ig/A/0.poster.jpg"}]},
                 "up:U": {"id": "up:U", "media": [{"type": "image", "key": "media/up/U/0.jpg"}]}}
        self.assertEqual(purge_media(store, items), 1)
        self.assertEqual(items["ig:A"], {"id": "ig:A", "ai": {"content": "Notes"}, "media": [{"type": "video", "duration": 9}]})
        # The quoted post's picture, another post's and one you uploaded stay
        self.assertEqual(sorted(store.list("media/")), ["media/ig/A/q0.jpg", "media/ig/AB/0.jpg", "media/up/U/0.jpg"])
        self.assertEqual(purge_media(store, items), 0)

    def test_a_failed_delete_is_tried_again(self):
        store = LocalStore(tempfile.mkdtemp())
        store.put_bytes("media/ig/A/0.jpg", b"x")
        store.put_json("data/deleted.json", {"media": ["ig:A"]})
        items = {"ig:A": {"id": "ig:A", "media": [{"type": "image", "key": "media/ig/A/0.jpg"}]}}
        delete, store.delete = store.delete, lambda key: 1 / 0
        self.assertEqual(purge_media(store, items), 0)
        self.assertTrue(items["ig:A"]["media"][0]["key"])
        store.delete = delete
        self.assertEqual(purge_media(store, items), 1)

    def test_only_what_the_caption_leaves_out_waits_for_modal(self):
        """With Modal, a new post has its caption read, and is flagged when that isn't enough. After two days without a look, the sync does it."""
        said = {"title": "T", "category": "AI and Claude", "useful": True, "display": "content", "content": "C", "sure": True}
        new = lambda **k: {"id": "ig:1", "platform": "ig", "media": [{"type": "video", "key": "k"}], "ai": None, "fetched_at": time.time(), **k}
        files, work = [(Path("v.mp4"), "video")], Path(tempfile.mkdtemp())

        def sort(item, modal=True, **more):
            with mock.patch.object(run, "_modal", [modal]), mock.patch.object(analyze, "enabled", return_value=True), \
                    mock.patch.object(analyze, "paused", return_value=False), mock.patch.object(analyze, "_ask_vision", return_value={**said, **more}):
                run._run_ai(item, files, work)
            return item["needs_ai"], item["ai"]["display"], item["ai"]["step"], "look" in item["ai"]
        self.assertEqual(sort(new()), (False, "content", "caption", False))  # the caption says it all
        self.assertEqual(sort(new(), sure=False), (True, "media", "caption", False))  # it doesn't: flagged
        self.assertEqual(sort(new(), category="Just for fun"), (False, "content", "caption", False))  # just for fun: hidden, never looked at
        self.assertEqual(sort(new(), category="Just for fun", sure=False)[0], True)
        self.assertEqual(sort(new(), modal=False, sure=True), (False, "content", "caption", False))  # no Modal: as ever
        late = new(fetched_at=time.time() - run.MODAL_WAIT - 1, ai={"title": "T", "step": "caption"}, needs_ai=True)
        self.assertEqual(sort(late), (False, "content", "caption", False))

    def test_kept_as_text_is_told_once(self):
        store, told = LocalStore(tempfile.mkdtemp()), []

        class Site:
            def call(self, op, **body):
                told.append((op, body["events"]))

        def post(i, display="content", kinds=("video",), **more):
            return {"id": i, "platform": i.split(":")[0], "status": "ok", "ai": {"display": display, "content": "Notes", "title": "T"},
                    "media": [{"type": k, "key": "k"} for k in kinds], **more}
        store.put_json("data/overrides.json", {"ig:mine": "media"})
        items = {p["id"]: p for p in (post("ig:1"), post("ig:2", kinds=("image", "image")), post("ig:3", "media"),
                                      post("ig:mine"), post("up:4", kinds=("image",)), post("ig:5", ai={"display": "content"}),
                                      post("ig:6", ai={"display": "content", "content": "Notes", "step": "caption"}))}
        self.assertEqual(say_kept_as_text(store, items, Site()), 2)
        self.assertEqual([(e["post"], e["did"]) for e in told[0][1]],
                         [("ig:1", "kept as text, with its video in the bin"), ("ig:2", "kept as text, with its pictures in the bin")])
        self.assertEqual(say_kept_as_text(store, items, Site()), 0)
        items.update({p["id"]: p for p in (post(f"x:{n}") for n in range(11))})
        self.assertEqual(say_kept_as_text(store, items, Site()), 11)
        self.assertEqual([(e["title"], e["texts"]) for e in told[1][1]], [("11 posts", 11)])
        self.assertEqual(len(told), 2)


if __name__ == "__main__":
    unittest.main()
