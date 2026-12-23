"""The words inside a document, as Markdown-ish text: PDF, Word, PowerPoint, Excel, EPUB, HTML, CSV, text.

Pictures, charts and layout aren't kept: this is for reading and searching. A scanned PDF has no
words in it, so it comes back empty.
"""
from __future__ import annotations

import csv
import io
import posixpath
import re
import zipfile
from html.parser import HTMLParser
from xml.etree import ElementTree

MAX_CHARS = 600_000      # per document
MAX_ROWS = 2000          # per sheet
MAX_UNZIPPED = 300 * 1024 * 1024

BY_MIME = {
    "application/pdf": "pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/epub+zip": "epub", "text/html": "html", "text/csv": "csv",
    "text/markdown": "md", "text/x-markdown": "md", "text/plain": "txt",
}
LABEL = {"pdf": "PDF", "docx": "Word document", "pptx": "Presentation", "xlsx": "Spreadsheet", "epub": "Book",
         "html": "Web page", "csv": "Table", "md": "Text", "txt": "Text"}


class Unreadable(Exception):
    """A document whose words can't be read, with why in plain language."""


def kind_of(name: str = "", mime: str = "") -> str:
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    ext = {"markdown": "md", "htm": "html", "text": "txt", "log": "txt", "tsv": "csv"}.get(ext, ext)
    return ext if ext in LABEL else BY_MIME.get((mime or "").split(";")[0].strip().lower(), "")


def tidy(text: str) -> str:
    text = (text or "").replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "")
    text = re.sub(r"[ \t\u00a0]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return text[:MAX_CHARS]


def extract(data: bytes, name: str = "", mime: str = "") -> tuple[str, str]:
    """(kind, text)."""
    kind = kind_of(name, mime)
    if not kind:
        raise Unreadable("this kind of file can't be read for its words")
    if kind in ("docx", "pptx", "xlsx", "epub"):
        _check_zip(data)
    try:
        text = {"pdf": _pdf, "docx": _docx, "pptx": _pptx, "xlsx": _xlsx, "epub": _epub, "html": _html,
                "csv": _csv, "md": _plain, "txt": _plain}[kind](data)
    except Unreadable:
        raise
    except Exception as e:
        raise Unreadable(f"couldn't open it ({type(e).__name__})") from None
    text = tidy(text)
    if not text:
        raise Unreadable("no words in it" + (" (a scan, maybe)" if kind == "pdf" else ""))
    return kind, text


def _check_zip(data: bytes) -> None:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if sum(i.file_size for i in z.infolist()) > MAX_UNZIPPED:
                raise Unreadable("too large when opened")
    except zipfile.BadZipFile:
        raise Unreadable("the file is damaged or has a password") from None


def _plain(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16"):
        try:
            if enc == "utf-16" and data[:2] not in (b"\xff\xfe", b"\xfe\xff"):
                continue
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1")


def _pdf(data: bytes) -> str:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted and not reader.decrypt(""):
        raise Unreadable("it has a password")
    pages, size = [], 0
    for page in reader.pages:
        text = (page.extract_text() or "").strip()
        if text:
            # Lines broken in the middle of a sentence are joined again
            pages.append(re.sub(r"(?<=[a-z,;])\n(?=[a-z])", " ", text))
            size += len(text)
        if size > MAX_CHARS:
            break
    return "\n\n".join(pages)


def _docx(data: bytes) -> str:
    from docx import Document
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    out = []
    for block in Document(io.BytesIO(data)).iter_inner_content():
        if isinstance(block, Paragraph):
            text = block.text.strip()
            style = (block.style.name if block.style is not None else "") or ""
            if not text:
                continue
            level = re.match(r"Heading (\d)", style)
            if style == "Title":
                out.append(f"# {text}")
            elif level:
                out.append(f"{'#' * min(4, int(level.group(1)))} {text}")
            else:
                out.append(f"- {text}" if style.startswith("List") else text)
        elif isinstance(block, Table):
            out.append(_table([[c.text for c in row.cells] for row in block.rows]))
    return "\n\n".join(out).replace("\n\n- ", "\n- ")


def _pptx(data: bytes) -> str:
    from pptx import Presentation

    out = []
    for n, slide in enumerate(Presentation(io.BytesIO(data)).slides, 1):
        title = slide.shapes.title.text_frame.text.strip() if slide.shapes.title is not None else ""
        lines = [f"## Slide {n}{': ' + ' '.join(title.split()) if title else ''}"]
        for shape in slide.shapes:
            if slide.shapes.title is not None and shape.shape_id == slide.shapes.title.shape_id:
                continue
            if shape.has_text_frame and shape.text_frame.text.strip():
                lines.append(shape.text_frame.text.strip())
            elif getattr(shape, "has_table", False) and shape.has_table:
                lines.append(_table([[c.text for c in row.cells] for row in shape.table.rows]))
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                lines.append(f"Notes: {notes}")
        out.append("\n\n".join(lines))
    return "\n\n".join(out)


def _xlsx(data: bytes) -> str:
    from openpyxl import load_workbook

    book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    out = []
    for sheet in book.worksheets:
        rows = []
        for row in sheet.iter_rows(values_only=True, max_row=MAX_ROWS, max_col=60):
            cells = ["" if v is None else str(v) for v in row]
            while cells and not cells[-1].strip():
                cells.pop()
            if cells:
                rows.append(cells)
        if rows:
            out.append(f"## {sheet.title}\n\n{_table(rows)}")
    return "\n\n".join(out)


def _csv(data: bytes) -> str:
    text = _plain(data)
    try:
        dialect = csv.Sniffer().sniff(text[:4000], delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    return _table([r for _, r in zip(range(MAX_ROWS), csv.reader(io.StringIO(text), dialect)) if any(c.strip() for c in r)])


def _table(rows: list[list[str]]) -> str:
    """Rows as a Markdown table."""
    width = max((len(r) for r in rows), default=0)
    lines = ["| " + " | ".join([" ".join(str(c).split()).replace("|", "\\|") for c in row] + [""] * (width - len(row))) + " |" for row in rows]
    if lines:
        lines.insert(1, "|" + "---|" * width)
    return "\n".join(lines)


class _Text(HTMLParser):
    BLOCK = {"p", "div", "section", "article", "br", "tr", "table", "ul", "ol", "blockquote", "pre", "figure", "header", "footer"}
    SKIP = {"script", "style", "noscript", "svg", "head", "template"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip += 1
        elif re.fullmatch(r"h[1-6]", tag):
            self.out.append("\n\n" + "#" * min(4, int(tag[1])) + " ")
        elif tag == "li":
            self.out.append("\n- ")
        elif tag in ("td", "th"):
            self.out.append(" | ")
        elif tag in self.BLOCK:
            self.out.append("\n\n" if tag == "p" else "\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self.skip = max(0, self.skip - 1)
        elif re.fullmatch(r"h[1-6]", tag) or tag == "p":
            self.out.append("\n\n")

    def handle_data(self, data):
        if not self.skip:
            self.out.append(re.sub(r"\s+", " ", data))


def _html(data: bytes) -> str:
    p = _Text()
    p.feed(_plain(data))
    p.close()
    return re.sub(r"\n +", "\n", "".join(p.out))


def _epub(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        ns = {"c": "urn:oasis:names:tc:opendocument:xmlns:container", "o": "http://www.idpf.org/2007/opf"}
        opf = ElementTree.fromstring(z.read("META-INF/container.xml")).find(".//c:rootfile", ns).get("full-path")
        root = ElementTree.fromstring(z.read(opf))
        files = {i.get("id"): i.get("href") for i in root.findall(".//o:manifest/o:item", ns)}
        out, size = [], 0
        for ref in root.findall(".//o:spine/o:itemref", ns):
            href = files.get(ref.get("idref"))
            if not href:
                continue
            try:
                text = _html(z.read(posixpath.normpath(posixpath.join(posixpath.dirname(opf), href.split("#")[0]))))
            except KeyError:
                continue
            out.append(text)
            size += len(text)
            if size > MAX_CHARS:
                break
    return "\n\n".join(out)
