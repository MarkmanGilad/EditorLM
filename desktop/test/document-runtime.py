"""Round-trip a synthetic bilingual source using only the installed desktop tools."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from docx import Document
from pypdf import PdfReader
import pypdfium2

runtime = Path(sys.argv[1]).resolve(strict=True)
windows = sys.platform == "win32"
python = runtime / ("python/python.exe" if windows else "python/bin/python3")
if not Path(sys.executable).samefile(python):
    raise RuntimeError("Run this check with the bundled Python")
office = runtime / ("office/program/soffice.exe" if windows else "office/LibreOffice.app/Contents/MacOS/soffice")
pandoc = runtime / ("pandoc/pandoc.exe" if windows else "pandoc/pandoc")
# LibreOffice creates nested dictionary help files beyond MAX_PATH even on a
# clean Windows host. Give the cleanup API an extended path, never the tools.
parent = Path(tempfile.gettempdir()).absolute()
cleanup_parent = str(parent)
if windows and not cleanup_parent.startswith("\\\\?\\"):
    cleanup_parent = "\\\\?\\" + ("UNC\\" + cleanup_parent[2:] if cleanup_parent.startswith("\\\\") else cleanup_parent)
with tempfile.TemporaryDirectory(prefix="editorlm-document-check-", dir=cleanup_parent) as temp:
    root = parent / Path(temp).name
    docx = root / "sample.docx"
    document = Document()
    document.add_paragraph("EditorLM pilot")
    document.add_paragraph("מסמך בדיקה בעברית")
    table = document.add_table(rows=2, cols=2)
    table.style = "Table Grid"
    for row, values in enumerate([("מזרח", "מערב"), ("33.15", "19%")]):
        for col, value in enumerate(values):
            table.cell(row, col).text = value
    document.save(docx)
    output = root / "sample.txt"
    subprocess.run([pandoc, docx, "-t", "plain", "-o", output], check=True, timeout=60)
    if "מסמך בדיקה בעברית" not in output.read_text(encoding="utf-8"):
        raise RuntimeError("Pandoc did not preserve the Hebrew source")
    # The embedded interpreter in LibreOffice must not change the signed app.
    subprocess.run([office, "-env:UserInstallation=" + (root/"profile").as_uri(), "--headless", "--convert-to",
                    "pdf", "--outdir", root, docx], check=True, timeout=100,
                   env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
    pdf = root / "sample.pdf"
    with pdf.open("rb") as source:
        pages = PdfReader(source).pages
        if len(pages) != 1 or "EditorLM" not in pages[0].extract_text():
            raise RuntimeError("Bundled office converter did not produce the source text")
    # Load only the installed project tools. Never write caches into the
    # installed (on macOS signed) application bundle.
    sys.dont_write_bytecode = True
    extension = Path(sys.argv[2]).resolve(strict=True) if len(sys.argv) == 3 else runtime.parent / "extensions/editorlm"
    tools = extension / "resources/project-shell/tools"
    sys.path.insert(0, str(tools.resolve(strict=True)))
    from pdf_reader import read_pdf
    from pdf_text import PdfTextExtractor
    with PdfTextExtractor(read_pdf(pdf)[0]) as extractor:
        text, info = extractor.page(1)
    if "מסמך בדיקה בעברית" not in text or info.get("warnings"):
        raise RuntimeError("Bundled extractor did not preserve the Hebrew sentence")
    lines = text.splitlines()
    associations = {}
    for grid in info.get("tables", []):
        cells = grid["cells"]
        for cell in cells:
            if cell["role"] == "value":
                heading = cells[cell["headers"][-1]]
                associations[lines[heading["line"]-1]] = lines[cell["line"]-1]
    if associations != {"מזרח": "33.15", "מערב": "19%"}:
        raise RuntimeError("Bundled extractor did not preserve Hebrew table headings and values")
    with pypdfium2.PdfDocument(str(pdf)) as rendered:
        image = rendered[0].render(scale=1).to_pil()
        if image.width < 100 or image.convert("L").getextrema()[0] >= 200:
            raise RuntimeError("Rendered test page has no readable marks")
        image.close()
print("Bundled Python, Pandoc, LibreOffice, Hebrew PDF extraction, table headings and page rendering passed.")
