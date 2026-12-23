"""Documents: reading files, the inbox the site fills, and Notion."""
import io
import json
import tempfile
import time
import unittest
import zipfile

from pipeline import docs, extract, notion, search
from pipeline.store import LocalStore


def docx_file() -> bytes:
    import docx
    d = docx.Document()
    d.add_heading("Trip plan", 1)
    d.add_paragraph("We go to Munnar in January")
    t = d.add_table(rows=2, cols=2)
    for r, row in enumerate((("Day", "Place"), ("1", "Top Station"))):
        for c, v in enumerate(row):
            t.cell(r, c).text = v
    out = io.BytesIO()
    d.save(out)
    return out.getvalue()


def pptx_file() -> bytes:
    from pptx import Presentation
    p = Presentation()
    s = p.slides.add_slide(p.slide_layouts[1])
    s.shapes.title.text = "Roadmap"
    s.placeholders[1].text = "Ship the reader first"
    s.notes_slide.notes_text_frame.text = "mention the deadline"
    out = io.BytesIO()
    p.save(out)
    return out.getvalue()


def xlsx_file() -> bytes:
    import openpyxl
    b = openpyxl.Workbook()
    b.active.title = "Budget"
    b.active.append(["Item", "Cost"])
    b.active.append(["Hotel", 4200])
    out = io.BytesIO()
    b.save(out)
    return out.getvalue()


def epub_file() -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/c.opf"/></rootfiles></container>')
        z.writestr("OEBPS/c.opf", '<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="a" href="b.xhtml" media-type="application/xhtml+xml"/><item id="z" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="z"/><itemref idref="a"/></spine></package>')
        z.writestr("OEBPS/a.xhtml", "<html><body><h1>One</h1><p>First chapter</p></body></html>")
        z.writestr("OEBPS/b.xhtml", "<html><body><p>Second chapter</p></body></html>")
    return out.getvalue()


def pdf_file() -> bytes:
    """A one-page PDF with a line of text, by hand."""
    stream = b"BT /F1 18 Tf 72 720 Td (The invoice is due in March) Tj ET"
    objs = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
            b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
            b"<</Length %d>>stream\n%s\nendstream" % (len(stream), stream), b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"]
    out, at = b"%PDF-1.4\n", []
    for n, o in enumerate(objs, 1):
        at.append(len(out))
        out += b"%d 0 obj%s endobj\n" % (n, o)
    start = len(out)
    out += b"xref\n0 6\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % a for a in at)
    return out + b"trailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % start


class Reading(unittest.TestCase):
    def test_kinds(self):
        for data, name, kind, *wants in (
            (docx_file(), "a.docx", "docx", "# Trip plan", "Munnar", "Top Station"),
            (pptx_file(), "a.pptx", "pptx", "Roadmap", "Ship the reader", "deadline"),
            (xlsx_file(), "a.xlsx", "xlsx", "Budget", "Hotel", "4200"),
            (epub_file(), "a.epub", "epub", "First chapter", "Second chapter"),
            (pdf_file(), "a.pdf", "pdf", "invoice is due in March"),
            (b"<html><script>bad()</script><h2>Hi</h2><p>There</p></html>", "a.html", "html", "Hi", "There"),
            (b"a,b\n1,2\n", "a.csv", "csv", "1"),
            ("caf\u00e9".encode("utf-16"), "a.txt", "txt", "caf\u00e9"),
        ):
            with self.subTest(name):
                got, text = extract.extract(data, name)
                self.assertEqual(got, kind)
                for w in wants:
                    self.assertIn(w, text)
        self.assertNotIn("bad()", extract.extract(b"<script>bad()</script><p>x</p>", "a.html")[1])
        epub = extract.extract(epub_file(), "a.epub")[1]
        self.assertLess(epub.index("First"), epub.index("Second"))  # in reading order, not by file name

    def test_unreadable(self):
        for data, name in ((b"nope", "a.docx"), (b"%PDF-1.4 broken", "a.pdf"), (b"x", "a.exe"), (b"PK\x03\x04junk", "a.xlsx")):
            with self.subTest(name), self.assertRaises(extract.Unreadable):
                extract.extract(data, name)


class Inbox(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = LocalStore(self.tmp.name)

    def send(self, record, stamp=1):
        self.store.put_json(f"docs-inbox/{record['id'].replace(':', '_')}.{stamp}.json", record)

    def test_files_and_notes(self):
        self.store.put_bytes("docs-files/gd_1.docx", docx_file())
        self.store.put_bytes("media/up/ab/original.pdf", pdf_file())
        self.store.put_bytes("media/up/cd/original.pdf", b"broken")
        self.send({"id": "gd:1", "title": "Trip", "file": "docs-files/gd_1.docx", "name": "file.docx", "version": "5", "type": "Google Doc", "url": "https://docs.google.com/x"})
        self.send({"id": "up:ab", "title": "Invoice", "file": "media/up/ab/original.pdf", "name": "Invoice.pdf"})
        self.send({"id": "up:cd", "title": "Bad", "file": "media/up/cd/original.pdf", "name": "Bad.pdf"})
        self.send({"id": "nb:1", "title": "N", "text": "old", "tags": ["a"], "by": "Claude"}, 1)
        self.send({"id": "nb:1", "title": "N", "text": "new words", "tags": ["a"], "by": "Claude"}, 2)
        self.send({"id": "nb:gone", "title": "N", "text": "x"})
        self.send({"id": "x:evil", "title": "N", "text": "x"})
        self.send({"id": "up:ef", "title": "Sneaky", "file": "data/index.json", "name": "a.txt"})
        items: dict = {}
        counts, finished = docs.take_inbox(self.store, items, {"nb:gone"})
        self.assertEqual(sorted(items), ["gd:1", "nb:1", "up:ab"])
        self.assertEqual(counts, {"added": 3, "updated": 1, "failed": 1})
        self.assertEqual(items["nb:1"]["text"], "new words")
        self.assertEqual(items["up:ab"]["doc"]["file"], "media/up/ab/original.pdf")
        self.assertNotIn("file", {k: v for k, v in items["gd:1"]["doc"].items() if v})
        self.assertIn("docs-files/gd_1.docx", finished)
        self.assertNotIn("media/up/ab/original.pdf", finished)
        self.assertNotIn("data/index.json", finished)
        self.assertEqual(self.store.get_json("data/sources/gd.json")["docs"], {"1": "5"})
        self.assertIn("up:cd", self.store.get_json("data/docs_failed.json"))
        self.assertIn("Munnar", self.store.get_bytes("media/gd/1/doc.md").decode())

    def test_what_search_gets(self):
        items: dict = {}
        text = "\n\n".join(f"Paragraph {n} " + "word " * 120 for n in range(200))
        it = docs.put(self.store, items, {"id": "nb:long", "title": "Long one"}, text)
        rows = search.passages(it, None, None, text)
        self.assertGreater(sum(r[0] == "doc" for r in rows), 80)
        self.assertLessEqual(len(docs.parts(text)), docs.MAX_PARTS)
        json.dumps(it)


class FakeNotion:
    def __init__(self, pages, bodies):
        self._pages, self.bodies, self.asked = pages, bodies, []

    def pages(self):
        return iter(self._pages)

    def markdown(self, page_id):
        self.asked.append(page_id)
        if page_id not in self.bodies:
            raise notion.NotionError("404 object_not_found")
        return self.bodies[page_id]


def page(i, title, edited="2026-12-01T10:00:00.000Z", **kw):
    return {"object": "page", "id": i, "last_edited_time": edited, "created_time": edited, "url": f"https://notion.so/{i}",
            "properties": {"Name": {"type": "title", "title": [{"plain_text": title}]}, **kw.pop("props", {})}, **kw}


class Notion(unittest.TestCase):
    def test_new_edited_deleted(self):
        with tempfile.TemporaryDirectory() as tmp:
            store, items = LocalStore(tmp), {}
            later = time.time() + 60
            pages = [page("a-1", "Plan", props={"Status": {"type": "status", "status": {"name": "Doing"}}}), page("b2", "Empty"),
                     page("c3", "Kid", parent={"page_id": "a1"}), page("d4", "Not shared")]
            client = FakeNotion(pages, {"a-1": '<callout icon="x">Build the **reader**</callout>', "b2": "", "c3": "Child words"})
            counts = notion.pull(store, items, set(), "t", later, client)
            self.assertEqual((counts["added"], counts["empty"], counts["failed"]), (2, 1, 1))
            self.assertEqual(items["nt:c3"]["doc"]["path"], "Plan")
            text = store.get_bytes("media/nt/a1/doc.md").decode()
            self.assertIn("Status: Doing", text)
            self.assertNotIn("<callout", text)
            # Nothing changed: nothing read
            client.asked.clear()
            notion.pull(store, items, set(), "t", later, client)
            self.assertEqual(client.asked, [])
            # An edit is read; a page deleted from docsource isn't
            pages[0]["last_edited_time"] = pages[2]["last_edited_time"] = "2026-12-02T10:00:00.000Z"
            items.pop("nt:c3")
            notion.pull(store, items, {"nt:c3"}, "t", later, client)
            self.assertEqual(client.asked, ["a-1"])
            # A run that stopped before saving the library: its pages come in again
            client.asked.clear()
            notion.pull(store, {}, {"nt:c3"}, "t", later, client)
            self.assertEqual(client.asked, ["a-1"])


if __name__ == "__main__":
    unittest.main()
