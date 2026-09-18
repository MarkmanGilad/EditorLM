"""Synthetic DOCX baseline and Writer mapping experiment (no user sources)."""
import argparse
import hashlib
import json
from pathlib import Path
import runpy
import shutil
import sys
import tempfile
import time
import zipfile

from docx import Document
from docx.shared import Inches
from docx.oxml import parse_xml
from docx.oxml.ns import qn
from PIL import Image, ImageDraw
from pypdf import PdfReader

TOOLS = Path(__file__).resolve().parents[1] / "resources/project-shell/tools"
sys.path.insert(0, str(TOOLS))
from office_renderer import check_package, find_soffice, run_office


def fail(reason):
    raise RuntimeError(reason)


def build_fixture(directory):
    pictures = []
    for name, color in (("A SHARED", "#afd9ff"), ("B TABLE", "#b5edb0"), ("C FLOAT", "#ffcbad")):
        image = Image.new("RGB", (360, 100), color)
        ImageDraw.Draw(image).text((20, 35), name, fill="black", font_size=26)
        target = directory / (name.replace(" ", "-") + ".png")
        image.save(target); image.close(); pictures.append(target)
    doc = Document()
    doc.sections[0].header.paragraphs[0].text = "HEADER EVIDENCE"
    doc.sections[0].footer.paragraphs[0].text = "FOOTER EVIDENCE"
    doc.add_paragraph("PAGE ONE - inline and floating")
    doc.add_paragraph("")  # Empty paragraphs count in the logical address contract.
    doc.add_paragraph().add_run().add_picture(str(pictures[0]), width=Inches(2.4))
    p = doc.add_paragraph("FLOAT ANCHOR")
    shape = p.add_run().add_picture(str(pictures[2]), width=Inches(2.4))
    inline = shape._inline
    inline.tag = qn("wp:anchor")
    for key, value in {"simplePos": "0", "relativeHeight": "1", "behindDoc": "0", "locked": "0", "layoutInCell": "1", "allowOverlap": "1", "distT": "0", "distB": "0", "distL": "0", "distR": "0"}.items(): inline.set(key, value)
    ns = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
    inline.insert(0, parse_xml('<wp:simplePos '+ns+' x="0" y="0"/>'))
    inline.insert(1, parse_xml('<wp:positionH '+ns+' relativeFrom="page"><wp:posOffset>3600000</wp:posOffset></wp:positionH>'))
    inline.insert(2, parse_xml('<wp:positionV '+ns+' relativeFrom="page"><wp:posOffset>2100000</wp:posOffset></wp:positionV>'))
    inline.insert(4, parse_xml('<wp:wrapNone '+ns+'/>'))
    doc.add_page_break()
    doc.add_paragraph("PAGE TWO - shared picture, table and VML group")
    doc.add_paragraph().add_run().add_picture(str(pictures[0]), width=Inches(2.4))
    table = doc.add_table(rows=1, cols=2)
    table.cell(0, 0).text = "TABLE EVIDENCE"
    table.cell(0, 1).paragraphs[0].add_run().add_picture(str(pictures[1]), width=Inches(2.4))
    p = doc.add_paragraph("GROUP ANCHOR")
    p.add_run()._r.append(parse_xml('''<w:pict xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml">
      <v:group id="fixture-group" style="width:180pt;height:60pt" coordorigin="0,0" coordsize="180,60">
       <v:rect id="fixture-box" style="position:absolute;left:0;top:0;width:180;height:60" fillcolor="#fff0a0">
        <v:textbox><w:txbxContent><w:p><w:r><w:t>VML GROUP EVIDENCE</w:t></w:r></w:p></w:txbxContent></v:textbox>
       </v:rect>
      </v:group></w:pict>'''))
    doc.add_paragraph("AFTER GROUP")
    output = directory / "fixture.docx"; doc.save(output)
    return output


def build_chart_fixture(directory):
    """A real chart plus its embedded workbook, transplanted into Word OOXML."""
    from io import BytesIO
    from pptx import Presentation
    from pptx.chart.data import CategoryChartData
    from pptx.enum.chart import XL_CHART_TYPE, XL_LABEL_POSITION
    from lxml import etree as XML
    directory.mkdir(parents=True, exist_ok=True)
    source = build_fixture(directory)
    data = CategoryChartData(); data.categories = ['Alpha', 'Beta']
    data.add_series('Observed values', [12, 7])
    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])
    chart = slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, 0, 0, Inches(5), Inches(3), data).chart
    chart.has_title = True; chart.chart_title.text_frame.text = 'CONTROLLED CHART'
    chart.plots[0].has_data_labels = True
    chart.plots[0].data_labels.position = XL_LABEL_POSITION.OUTSIDE_END
    stream = BytesIO(); presentation.save(stream)
    with zipfile.ZipFile(stream) as package:
        chart_parts = {name.replace('ppt/', 'word/', 1): package.read(name) for name in package.namelist()
                       if name.startswith(('ppt/charts/', 'ppt/embeddings/'))}
        chart_types = XML.fromstring(package.read('[Content_Types].xml'))
    document = Document(source)
    document.add_page_break(); document.add_paragraph('CHART ORIGINAL: Alpha 12; Beta 7')
    inline = document.add_paragraph().add_run().add_picture(str(directory / 'A-SHARED.png'), width=Inches(5))._inline
    inline.extent.cy = Inches(3)
    graphic = inline.graphic.graphicData
    for child in list(graphic): graphic.remove(child)
    graphic.set('uri', 'http://schemas.openxmlformats.org/drawingml/2006/chart')
    graphic.append(parse_xml('<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="fixture-chart"/>'))
    document.save(source)
    with zipfile.ZipFile(source) as package: files = {name: package.read(name) for name in package.namelist()}
    relationships = XML.fromstring(files['word/_rels/document.xml.rels'])
    XML.SubElement(relationships, '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',
                   Id='fixture-chart', Type='http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart', Target='charts/chart1.xml')
    types = XML.fromstring(files['[Content_Types].xml'])
    for entry in chart_types:
        name = entry.get('PartName', '')
        if name.startswith('/ppt/charts/'):
            entry.set('PartName', name.replace('/ppt/', '/word/', 1)); types.append(entry)
        elif entry.get('Extension') == 'xlsx': types.append(entry)
    files.update(chart_parts)
    files['word/_rels/document.xml.rels'] = XML.tostring(relationships)
    files['[Content_Types].xml'] = XML.tostring(types)
    with zipfile.ZipFile(source, 'w') as package:
        for name, content in files.items(): package.writestr(name, content)
    return source


def build_mapping_fixture(directory):
    """Repeated captions/assets and logical containers spanning physical pages."""
    from copy import deepcopy
    from docx.shared import Pt
    from lxml import etree as XML
    source = build_fixture(directory)
    with zipfile.ZipFile(source) as package:
        body = XML.fromstring(package.read('word/document.xml')).find(qn('w:body'))
        floating = deepcopy(next(body.iter(qn('wp:anchor'))))
    document = Document()
    section = document.sections[0]
    section.top_margin = section.bottom_margin = Inches(0.75)
    style = document.styles['Normal']; style.font.size = Pt(11)
    style.paragraph_format.space_after = Pt(0)
    style.paragraph_format.line_spacing = Pt(14)
    paragraph = document.add_paragraph()
    for n in range(58): paragraph.add_run(f'LONG PARAGRAPH LINE {n + 1:02d}').add_break()
    # Reuse the registered orange picture relation but give this logical
    # paragraph a floating occurrence near its last run, on a later page.
    placeholder = paragraph.add_run().add_picture(str(directory / 'C-FLOAT.png'), width=Inches(2.4))
    relation = next(placeholder._inline.iter(qn('a:blip'))).get(qn('r:embed'))
    next(floating.iter(qn('a:blip'))).set(qn('r:embed'), relation)
    floating.find(qn('wp:positionH')).find(qn('wp:posOffset')).text = '3600000'
    floating.find(qn('wp:positionV')).find(qn('wp:posOffset')).text = '1000000'
    placeholder._inline.getparent().replace(placeholder._inline, floating)
    table = document.add_table(rows=45, cols=2)
    for n, row in enumerate(table.rows):
        row.cells[0].text = f'ROW {n + 1:02d}'
        row.cells[1].text = 'REPEATED CAPTION' if n in (0, 40) else 'TABLE CONTINUATION'
        if n in (0, 40):
            row.cells[1].paragraphs[0].add_run().add_picture(str(directory / 'A-SHARED.png'), width=Inches(1.2))
    document.add_paragraph('END OF MULTIPAGE FIXTURE')
    document.save(source)
    return source


def run(directory, render):
    directory.mkdir(parents=True, exist_ok=True)
    source = build_fixture(directory)
    original = source.read_bytes(); digest = hashlib.sha256(original).hexdigest()
    extractor = runpy.run_path(str(TOOLS / "extract-source.py"))["extract_docx"]
    text, locations = extractor(source)
    expected_text = ["PAGE ONE", "PAGE TWO", "TABLE EVIDENCE", "HEADER EVIDENCE", "FOOTER EVIDENCE", "VML GROUP EVIDENCE"]
    report = {"sourceSha256": digest, "expected": {"text": expected_text,
              "imageOccurrences": 4, "distinctImages": 3, "floatingOccurrences": 1, "vmlGroups": 1,
              "mappingTruth": "No verified pages assigned by source XML; inspect derivative separately"},
              "baseline": {"text": text, "locations": locations, "missingText": [v for v in expected_text if v not in text]},
              "mappingStatus": "unresolved", "visualVerified": False}
    with zipfile.ZipFile(source) as package:
        from lxml import etree as XML
        root = XML.fromstring(package.read("word/document.xml"))
        report["fixtureInventory"] = {"imageOccurrences": len(list(root.iter(qn("a:blip")))),
            "floatingOccurrences": len(list(root.iter(qn("wp:anchor")))),
            "vmlGroups": len(list(root.iter("{urn:schemas-microsoft-com:vml}group"))),
            "mediaFiles": len([n for n in package.namelist() if n.startswith("word/media/")])}
        assert report["fixtureInventory"] == {"imageOccurrences": 4, "floatingOccurrences": 1, "vmlGroups": 1, "mediaFiles": 3}
        check_package(package, fail)
    if render:
        executable = find_soffice()
        if not executable: fail("office_renderer_missing")
        started = time.monotonic()
        with tempfile.TemporaryDirectory(prefix="writer-profile-", dir=directory) as temporary:
            profile = Path(temporary)
            version = run_office(executable, ['-env:UserInstallation='+profile.as_uri(), '--version'], 10, fail, "writer").stdout.strip()
            copy = profile / source.name; shutil.copyfile(source, copy)
            options = {"ExportNotes": {"type": "boolean", "value": "false"}}
            run_office(executable, ['-env:UserInstallation='+profile.as_uri(), '--headless', '--norestore', '--nodefault',
                '--convert-to', 'pdf:writer_pdf_Export:'+json.dumps(options), '--outdir', str(directory), str(copy)], 60, fail, "writer")
        output = directory / "fixture.pdf"
        reader = PdfReader(output, strict=True)
        report["writer"] = {"version": version, "seconds": time.monotonic()-started,
            "options": options, "pdfSha256": hashlib.sha256(output.read_bytes()).hexdigest(),
            "pages": [{"page": i+1, "text": p.extract_text(), "width": float(p.mediabox.width), "height": float(p.mediabox.height)} for i, p in enumerate(reader.pages)]}
        import pypdfium2 as pdfium
        with pdfium.PdfDocument(str(output)) as pdf:
            for number in range(len(pdf)):
                page = pdf[number]
                try:
                    bitmap = page.render(scale=1.25)
                    try:
                        image = bitmap.to_pil()
                        try: image.save(directory / f"page-{number+1}.png")
                        finally: image.close()
                    finally: bitmap.close()
                finally: page.close()
    assert source.read_bytes() == original
    (directory / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"missingText": report["baseline"]["missingText"], "mappingStatus": report["mappingStatus"],
                      "pageCount": len(report.get("writer", {}).get("pages", []))}, ensure_ascii=True))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--render", action="store_true")
    args = parser.parse_args()
    run(Path(args.output_dir).resolve(), args.render)
