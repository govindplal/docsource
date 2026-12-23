"""Web pages: articles, sites, pages that can't be opened."""
import tempfile
import unittest
from unittest import mock

from pipeline import docs, search, web
from pipeline.store import LocalStore

PARA = "The reranker reads the question next to each result and scores how well the two fit together, which a plain word match cannot do. "
ARTICLE = f"""<html><head><title>How rerankers work | Some Blog</title><meta property="og:title" content="How rerankers work">
<meta property="og:type" content="article"><meta name="description" content="A plain guide to rerankers"><meta charset="windows-1252"></head>
<body><nav><a href="/">Home</a><a href="/subscribe">Subscribe to our newsletter now</a></nav>
<article><h1>How rerankers work</h1><p>{PARA * 3}</p><h2>When to use one</h2><p>{PARA * 3}</p><ul><li>Long queries</li><li>Mixed sources</li></ul><p>{PARA * 2} Café.</p></article>
<footer>Cookie settings and legal words</footer><script>bad()</script></body></html>""".encode()
SITE = b"""<html><head><title>AI Engineering Lab</title><meta name="description" content="Learn AI engineering step by step"></head>
<body><nav><a href="/tokens">Tokens</a><a href="/rag">Retrieval</a><a href="/agents">Agents</a></nav>
<h1>Learn AI engineering</h1><p>From the first token to production.</p><h2>Foundations</h2><h2>Agents</h2></body></html>"""


class Pages(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.store, self.items = LocalStore(tmp.name), {}

    def save(self, url, data=None, mime="text/html", error=None, drawn=None, **kw):
        record = {"id": "wb:" + kw.pop("id", "a1"), "url": url, **kw}
        with mock.patch.object(web, "fetch", side_effect=error or (lambda u: (data, mime, u))), \
             mock.patch.object(web, "render", return_value=drawn):
            return web.take(self.store, self.items, record, None)

    def test_article(self):
        it = self.save("https://blog.example.com/rerankers", ARTICLE)
        text = self.store.get_bytes("media/wb/a1/doc.md").decode()
        self.assertEqual((it["doc"]["web"], it["doc"]["type"], it["doc"]["path"]), ("article", "Article", "blog.example.com"))
        self.assertEqual(it["doc"]["title"], "How rerankers work")
        self.assertIn("When to use one", text)
        self.assertIn("Long queries", text)
        for junk in ("Subscribe", "Cookie", "bad()"):
            self.assertNotIn(junk, text)
        self.assertTrue(it["needs_ai"])

    def test_sent_by_the_extension(self):
        with mock.patch.object(web, "fetch", side_effect=AssertionError("no need to fetch")):
            it = web.take(self.store, self.items, {"id": "wb:b", "url": "https://blog.example.com/x"}, ARTICLE)
        self.assertIn("Caf\u00e9", self.store.get_bytes(it["doc"]["text"]).decode())  # UTF-8, whatever the page says

    def test_site_and_the_ai(self):
        it = self.save("https://lab.example.com/", SITE)
        self.assertEqual((it["doc"]["web"], it["doc"]["title"]), ("site", "AI Engineering Lab"))
        seen = {}

        def ask(prompt, schema):
            seen["prompt"] = prompt
            return {"kind": "site", "about": "A free course on AI engineering.", "inside": ["Tokens", "Retrieval", "Agents", 3], "category": "Learning and productivity", "tags": ["AI", "course"]}
        web.sort(self.store, it, ask)
        self.assertIn("Retrieval", seen["prompt"])
        self.assertEqual(it["doc"]["inside"], ["Tokens", "Retrieval", "Agents"])
        self.assertEqual(it["doc"]["type"], "Website")
        self.assertNotIn("outline", it["doc"])
        self.assertEqual(it["ai"]["summary"], "A free course on AI engineering.")
        self.assertIn("Retrieval", search.notes_text(it))

    def test_a_pdf_stays_a_pdf(self):
        from tests.test_docs import pdf_file
        it = self.save("https://example.com/files/invoice-march", pdf_file(), mime="application/pdf")
        web.sort(self.store, it, lambda p, s: {"kind": "site", "about": "An invoice", "inside": ["a"], "category": "nonsense", "tags": []})
        self.assertEqual((it["doc"]["web"], it["doc"]["type"], it["doc"]["inside"], it["ai"]["category"]), ("article", "PDF", [], "Other useful"))
        self.assertEqual(it["doc"]["title"], "invoice march")

    def test_needs_scripts(self):
        it = self.save("https://app.example.com/guide", b"<html><title>App</title><div id=root></div></html>", drawn=ARTICLE)
        self.assertIn("When to use one", self.store.get_bytes(it["doc"]["text"]).decode())

    def test_cannot_open(self):
        it = self.save("https://x.example.com/some-long-title", error=web.Unreachable("it needs signing in"), title="My page")
        self.assertEqual((it["doc"]["title"], it["doc"]["problem"], it["needs_ai"]), ("My page", "it needs signing in", False))
        it = self.save("https://y.example.com/some-long-title", b"<title>Just a moment...</title>", id="c")
        self.assertIn("robots", it["doc"]["problem"])
        # A page that could be read before keeps its text
        self.save("https://blog.example.com/rerankers", ARTICLE, id="d")
        it = self.save("https://blog.example.com/rerankers", error=web.Unreachable("it didn't answer"), id="d")
        self.assertIn("When to use one", self.store.get_bytes(it["doc"]["text"]).decode())
        self.assertEqual(it["doc"]["title"], "How rerankers work")

    def test_only_the_open_web(self):
        for url in ("http://169.254.169.254/latest", "http://localhost/", "http://10.0.0.4/", "file:///etc/passwd", "http://[::1]/"):
            with self.subTest(url), self.assertRaises(web.Unreachable):
                web.fetch(url)

    def test_through_the_inbox(self):
        self.store.put_bytes("docs-files/wb_z.html", ARTICLE)
        self.store.put_json("docs-inbox/wb_z.1.json", {"id": "wb:z", "url": "https://blog.example.com/r", "file": "docs-files/wb_z.html"})
        self.store.put_json("docs-inbox/wb_y.1.json", {"id": "wb:y", "url": "javascript:alert(1)"})
        counts, finished = docs.take_inbox(self.store, self.items, set())
        self.assertEqual((counts["added"], counts["failed"], sorted(self.items)), (1, 1, ["wb:z"]))
        self.assertIn("docs-files/wb_z.html", finished)


if __name__ == "__main__":
    unittest.main()
