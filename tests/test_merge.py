"""Results waiting in ai/ (from the laptop page or the Modal job) merge into the library safely."""
import tempfile
import unittest

from pipeline.run import merge_browser_results, update_not_saved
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


if __name__ == "__main__":
    unittest.main()
