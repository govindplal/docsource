"""How saves are weighed against each other, and what's sent when something changes."""
import json
import tempfile
import time
import unittest

import numpy as np

from pipeline import weights
from pipeline.store import LocalStore


def at(degrees):
    """A direction: the closeness of two is the cosine of the angle between them."""
    a = np.radians(degrees)
    return [float(np.cos(a)), float(np.sin(a))]


class Site:
    def __init__(self):
        self.rows = {}

    def call(self, op, rows):
        assert op == "near" and len(rows) <= weights.BATCH
        self.rows.update(rows)

    def near(self, i):
        return dict(json.loads(self.rows[i]))


class WeightTests(unittest.TestCase):
    def setUp(self):
        self.store = LocalStore(tempfile.mkdtemp())
        self.own = {"x:a": [at(0)], "x:b": [at(20)], "x:c": [at(45)], "x:d": [at(120)], "nt:doc": [at(200), at(125), at(5)]}
        self.known = {i: {"v": "1", "vids": [f"{i}#p"]} for i in self.own}

    def run_once(self):
        site = Site()
        return weights.update(self.store, site, self.known, lambda i: self.own[i]), site

    def test_weights(self):
        _, site = self.run_once()
        a = site.near("x:a")
        self.assertEqual(a["x:b"], 0.94)
        self.assertEqual(a["x:c"], 0.707)  # a weaker one is kept, with its weight
        self.assertNotIn("x:d", a)         # nothing to do with it
        self.assertEqual(a["nt:doc"], 0.996)  # a document counts with its closest part
        self.assertEqual(site.near("nt:doc")["x:a"], 0.996)  # the same from both sides
        self.assertEqual([i for i, _ in json.loads(site.rows["x:a"])][:2], ["nt:doc", "x:b"])

    def test_every_very_close_one_is_kept(self):
        self.own = {f"x:{n}": [at(n / 20)] for n in range(weights.WEAKER + 40)}
        self.known = {i: {"v": "1", "vids": [f"{i}#p"]} for i in self.own}
        _, site = self.run_once()
        self.assertEqual(len(site.near("x:0")), weights.WEAKER + 39)

    def test_only_what_changed(self):
        self.run_once()
        self.assertEqual(self.run_once()[0], {"weighed": 0})
        self.own["x:d"], self.known["x:d"]["v"] = [at(100)], "2"
        read = []
        site = Site()
        weights.update(self.store, site, self.known, lambda i: read.append(i) or self.own[i])
        self.assertEqual(read, ["x:d"])
        self.assertNotIn("x:a", site.rows)
        self.known["x:b"].update(v="", vids=[])  # hidden: it's connected to nothing any more
        _, site = self.run_once()
        self.assertEqual(site.rows["x:b"], "")
        self.assertNotIn("x:b", site.near("x:a"))
        self.assertNotIn("c", self.known["x:b"])

    def test_a_big_library_is_quick(self):
        rng = np.random.default_rng(1)
        rows = rng.normal(size=(6000, 256)).astype(np.float32)
        rows /= np.linalg.norm(rows, axis=1, keepdims=True)
        owner = np.r_[np.repeat(np.arange(1500), 3), np.arange(1500, 3000)]
        first = np.searchsorted(owner, np.arange(3000))
        start = time.time()
        self.assertEqual(weights.pairs(owner, first, rows).shape, (3000, 3000))
        self.assertLess(time.time() - start, 10)
