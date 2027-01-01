"""Controlled input for scripts/test-reading-tags.cjs. No live source or OCR service."""
import hashlib
import json
import runpy
import sys
from pathlib import Path

import docx
from docx.oxml import OxmlElement
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject


def word(target, actions=False):
    document = docx.Document()
    heading = document.add_heading("מילים חוזרות", 1)
    if actions:
        from docx.oxml.ns import qn
        from docx.opc.constants import RELATIONSHIP_TYPE as RT
        from docx.shared import Pt
        heading.alignment = 2
        heading.paragraph_format.space_after = Pt(3)
        link = OxmlElement("w:hyperlink")
        link.set(qn('r:id'), heading.part.relate_to('editorlm://editorlm.editorlm/open-pdf?path=sample.pdf&page=2',
                                                    RT.HYPERLINK, is_external=True))
        run = OxmlElement("w:r")
        text = OxmlElement("w:t")
        text.text = "Open Link"
        run.append(text)
        link.append(run)
        heading._p.insert(1, link)
        document.add_comment(heading.runs[0], text="Adjacent comment", author="Synthetic", initials="S")
    p = document.add_paragraph("לפני ")
    p.add_run("ליווי ").bold = True
    p.add_run("שבועי")
    p.add_run(" וגם ליווי שבועי")
    p._p.get_or_add_pPr().append(OxmlElement("w:bidi"))
    document.add_paragraph("Paragraph 3 then\t space")
    document.add_paragraph("")
    document.add_paragraph("Same")
    table = document.add_table(rows=2, cols=2)
    for cell, text in zip(table._cells, ["כותרת", "מחיר", "ליווי שבועי", "120 ₪"]):
        cell.text = text
    document.add_paragraph("Same")
    document.sections[0].header.paragraphs[0].text = "מסמך כותרת עליונה"
    document.sections[0].footer.paragraphs[0].text = "מסמך כותרת תחתונה"
    document.add_page_break()
    document.add_paragraph("Last paragraph in a second page 96%")
    document.save(target)


def pdf(target, actions=False):
    writer = PdfWriter()
    font = DictionaryObject({NameObject("/" + key): NameObject("/" + val)
                             for key, val in (("Type", "Font"), ("Subtype", "Type1"), ("BaseFont", "Helvetica"))})
    for i in range(3):
        page = writer.add_blank_page(width=612, height=792)
        page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): DictionaryObject({NameObject("/F"): font})})
        body = DecodedStreamObject()
        if i == 1:
            # Two blocks for simulated scan words. Only the retained OCR knows their text.
            body.set_data(b"0.6 g 68 650 68 20 re f 143 650 82 20 re f")
        else:
            line = "First evidence then another evidence today" if not i else "Last page sample text"
            # The annotated line sits just above the selection. The image and
            # the letters share one canvas, apart from the clickable layers.
            drawing = ("q 36 0 0 16 279 684 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID 118867> EI Q "
                       "0.75 0.88 1 rg 320 684 44 15 re f 0 g BT /F 12 Tf 326 687 Td (Link) Tj ET "
                       if actions and not i else "")
            body.set_data((drawing + "BT /F 20 Tf 68 660 Td (" + line + ") Tj ET").encode("ascii"))
        page[NameObject("/Contents")] = writer._add_object(body)
    if actions:
        from pypdf.annotations import Link, Text
        writer.add_annotation(page_number=0, annotation=Link(rect=(320, 684, 364, 699),
                              url="editorlm://editorlm.editorlm/open-slide?path=slides.pptx&slide=2"))
        writer.add_annotation(page_number=0, annotation=Text(rect=(370, 682, 389, 702), text="Adjacent comment", open=False))
    writer.write(target)



def scaled(target, fmt):
    # The same 1,000 unique selections, 20 on each of 50 pages.
    lines = [f"Source passage Number{i:04d} in a separate line" for i in range(1000)]
    if fmt == "docx":
        document = docx.Document()
        for i, line in enumerate(lines):
            p = document.add_paragraph(line)
            if i and i % 20 == 0:
                p.paragraph_format.page_break_before = True
        document.save(target)
        return
    writer = PdfWriter()
    font = DictionaryObject({NameObject("/" + key): NameObject("/" + val)
                             for key, val in (("Type", "Font"), ("Subtype", "Type1"), ("BaseFont", "Helvetica"))})
    for i in range(0, len(lines), 20):
        page = writer.add_blank_page(width=612, height=792)
        page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): DictionaryObject({NameObject("/F"): font})})
        body = DecodedStreamObject()
        content = "\n".join(f"BT /F 14 Tf 60 {720 - n * 30} Td ({line}) Tj ET" for n, line in enumerate(lines[i:i+20]))
        body.set_data(content.encode("ascii"))
        page[NameObject("/Contents")] = writer._add_object(body)
    writer.write(target)


def write(file, obj):
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf8")
    return hashlib.sha256(file.read_bytes()).hexdigest()


def scan(destination, source, digest, entries):
    root = ".editorlm/processed/test/ocr/check1/run1"
    raw = root + "/raw/page-0002.azure.json"
    page = {"pageNumber": 1, "width": 8.5, "height": 11, "unit": "inch", "words": []}
    for content, left, right in [("First", 68, 136), ("second", 143, 225)]:
        page["words"].append({"content": content, "polygon": [p / 72 for p in
                               (left, 122, right, 122, right, 142, left, 142)]})
    checksum = write(destination / raw, page)
    write(destination / root / "manifest.json", {
        "sourcePath": source, "sourceFingerprint": digest,
        "sourceBinding": {"sourceId": "fixture", "versionId": "v1", "sourceSha256": digest},
        "pages": [{"page": 2, "mode": "ocr", "rawAzurePath": raw, "artifactHashes": {"rawAzurePath": checksum},
                   "provider": "azure-document-intelligence", "rotationApplied": 90}]})
    assert [row["sourceLocation"] for row in entries] == ["page[1]", "page[3]"]
    entries[1].update(parsedTextLineStart=5, parsedTextLineEnd=5)
    entries.insert(1, {"sourceLocation": "page[2]", "pageNumber": 2, "kind": "ocr-unreviewed",
                       "ocrProvider": "azure-document-intelligence", "ocrRawResultPath": raw,
                       "parsedTextLineStart": 3, "parsedTextLineEnd": 3})
    return {"ocrManifestPath": root + "/manifest.json"}


def snapshot(output, name, path, text, entries, processed):
    source = "sources/" + path.name
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    text_digest = hashlib.sha256(text.encode("utf8")).hexdigest()
    relative = f".editorlm/processed/test/{name}/location-map.json"
    map_digest = write(output / relative, {"schemaVersion": 3, "sourcePath": source,
                        "sourceSha256": digest, "canonicalTextSha256": text_digest, "entries": entries})
    record = {"format": path.suffix[1:], "lastProcessed": {**processed, "locationMapPath": relative,
              "locationMapSha256": map_digest}}
    version = {"sourceId": "fixture", "versionId": "v1", "canonicalRevision": 1,
               "sourceSha256": digest, "canonicalTextSha256": text_digest}
    write(output / (name + ".json"), {"source": source, "file": path.name,
          "canonical": {"text": text, "lines": text.splitlines(), "entries": entries,
                        "record": record, "version": version}})


if __name__ == "__main__":
    tools = Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
    sys.path.insert(0, str(tools))
    extractor = runpy.run_path(str(tools / "extract-source.py"))
    output = Path(sys.argv[1])
    if len(sys.argv) > 2 and sys.argv[2] == "hebrew":
        path = output / "hebrew.pdf"
        text, entries = extractor["extract_pdf"](path)
        assert text.count("ליווי שבועי") == 2 and "2026" in text and "52" in text
        snapshot(output, "hebrew", path, text, entries, {})
        sys.exit(0)
    output.mkdir(exist_ok=False)
    load_test = sys.argv[2:] == ["scale"]
    for fmt, generate in [("docx", word), ("pdf", pdf)]:
        path = output / ("בדיקה # 1." + fmt)
        if load_test:
            scaled(path, fmt)
        else:
            generate(path, actions=sys.argv[2:] == ["actions"])
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        source = "sources/" + path.name
        text, entries = extractor["extract_" + fmt](path)
        processed = {}
        if fmt == "pdf" and not load_test:
            processed = scan(output, source, digest, entries)
            text = text.replace("\n\n", "\n\nFirst second\n\n")
        snapshot(output, fmt, path, text, entries, processed)
