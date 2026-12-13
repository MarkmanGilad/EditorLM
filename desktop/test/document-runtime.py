"""Round-trip a synthetic bilingual source using only the installed desktop tools."""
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
    document.save(docx)
    output = root / "sample.txt"
    subprocess.run([pandoc, docx, "-t", "plain", "-o", output], check=True, timeout=60)
    if "מסמך בדיקה בעברית" not in output.read_text(encoding="utf-8"):
        raise RuntimeError("Pandoc did not preserve the Hebrew source")
    subprocess.run([office, "-env:UserInstallation=" + (root/"profile").as_uri(), "--headless", "--convert-to",
                    "pdf", "--outdir", root, docx],check=True,timeout=100)
    pdf = root / "sample.pdf"
    with pdf.open("rb") as source:
        pages = PdfReader(source).pages
        if len(pages) != 1 or "EditorLM" not in pages[0].extract_text():
            raise RuntimeError("Bundled office converter did not produce the source text")
    with pypdfium2.PdfDocument(str(pdf)) as rendered:
        image = rendered[0].render(scale=1).to_pil()
        if image.width < 100 or image.convert("L").getextrema()[0] >= 200:
            raise RuntimeError("Rendered test page has no readable marks")
        image.close()
print("Bundled Python, Pandoc, LibreOffice, PDF text extraction and page rendering passed.")
