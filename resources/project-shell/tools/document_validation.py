"""Read-only local checks for existing HTML/PDF deliverables; no network access."""
import hashlib
import math
from pathlib import Path
import tempfile
from urllib.parse import unquote


from local_document_links import HtmlInventory, check_local_reference


def reference_report(findings, scope):
    status = "failed" if any(f["status"] == "broken" for f in findings) else "not_checked" if any(f["status"] == "not_checked" for f in findings) else "passed"
    return {"status": status, "scope": scope, "findings": findings}


def html_checks(source, root=None):
    parsed = HtmlInventory()
    parsed.feed(source.read_text(encoding="utf-8-sig")); parsed.close()
    if parsed.tags.count("html") != 1 or parsed.tags.count("body") != 1:
        raise ValueError("Expected one HTML document element and one body element")
    findings = []
    for href in parsed.links:
        if (href.startswith("#") or href == "") and not parsed.base:
            anchor = unquote(href[1:])
            valid = not anchor or parsed.ids.count(anchor) == 1
            findings.append({"reference": href, "status": "valid" if valid else "broken",
                             "reason": "Local document anchor" if valid else "Missing or duplicate local anchor"})
        elif not parsed.base:
            findings.append(check_local_reference(root, source, href))
        else:
            findings.append({"reference": href, "status": "not_checked", "reason": "Base URL requires separate verification"})
    return ({"status": "passed", "scope": "UTF-8 decoding and HTML/body inventory only; not complete HTML5 syntax or browser layout validation"},
            reference_report(findings, "Local anchors and supported project targets only; not evidence verification"))


def pdf_checks(source, root=None):
    from pypdf.errors import PdfReadError
    try:
        return inspect_pdf(source, root)
    except (PdfReadError, TypeError, KeyError, AttributeError) as error:
        raise ValueError("Invalid PDF structure: " + str(error)) from error


def inspect_pdf(source, root=None):
    from pypdf import PdfReader
    from pypdf.generic import ArrayObject, IndirectObject
    with source.open("rb") as stream:
        reader = PdfReader(stream, strict=True)
        if reader.is_encrypted: raise ValueError("Encrypted PDF requires a separately authorized readable copy")
        count = len(reader.pages)
        if not count or count > 10000: raise ValueError("PDF must contain 1–10000 pages for local validation")
        pages = {}
        for index, page in enumerate(reader.pages):
            rectangle = [float(v) for v in page.mediabox]
            if not all(math.isfinite(v) for v in rectangle) or rectangle[2] <= rectangle[0] or rectangle[3] <= rectangle[1]:
                raise ValueError("Invalid PDF page rectangle at page " + str(index + 1))
            ref = page.indirect_reference
            if ref: pages[(ref.idnum, ref.generation)] = index
        named = reader.named_destinations
        def valid_destination(destination):
            if isinstance(destination, IndirectObject): destination = destination.get_object()
            if isinstance(destination, ArrayObject):
                if not destination: return False
                target = destination[0]
                if isinstance(target, IndirectObject): return (target.idnum, target.generation) in pages
                return False  # Local destinations require a page object, not a remote page index.
            if isinstance(destination, str) and destination in named:
                number = reader.get_destination_page_number(named[destination])
                return number is not None and 0 <= number < count
            return False
        findings = []
        for index, page in enumerate(reader.pages):
            for reference in page.get("/Annots", []):
                annotation = reference.get_object()
                if annotation.get("/Subtype") != "/Link": continue
                action = annotation.get("/A")
                if action is not None: action = action.get_object()
                destination = annotation.get("/Dest")
                if action and action.get("/S") == "/GoTo": destination = action.get("/D")
                if destination is not None:
                    valid = valid_destination(destination)
                    findings.append({"page": index + 1, "status": "valid" if valid else "broken", "reason": "Local PDF destination" if valid else "Missing or invalid local PDF destination"})
                elif action and action.get("/S") == "/URI":
                    findings.append({"page": index + 1, **check_local_reference(root, source, action.get("/URI"))})
                elif action:
                    findings.append({"page": index + 1, "status": "not_checked", "reason": "External or executable PDF action not followed"})
                else:
                    findings.append({"page": index + 1, "status": "broken", "reason": "PDF link has no destination"})
        return ({"status": "passed", "pageCount": count, "scope": "Strict local PDF parsing and page rectangles; not rendered appearance"},
                reference_report(findings, "Local PDF destinations and supported project URI targets only; not evidence verification"))


def render_pdf(root, source):
    result = {"status": "unavailable", "visualVerified": False}
    try:
        import pypdfium2 as pdfium
    except ImportError:
        return dict(result, reason="pdf_page_renderer_missing")
    base = (root / ".editorlm/tmp/document-review").resolve()
    base.relative_to(root.resolve())
    base.mkdir(parents=True, exist_ok=True)
    directory = Path(tempfile.mkdtemp(prefix="pdf-", dir=base))
    try:
        with pdfium.PdfDocument(str(source)) as document:
            if len(document) > 100: return dict(result, reason="automatic_review_render_limit_100_pages")
            pages = []
            for number in range(len(document)):
                page = document[number]
                try:
                    width, height = page.get_size()
                    if width * height * 2.25 > 25_000_000:
                        return dict(result, reason="automatic_review_render_pixel_limit")
                    bitmap = page.render(scale=1.5)
                    try:
                        image = bitmap.to_pil()
                        try:
                            target = directory / f"page-{number + 1:04}.png"
                            image.save(target)
                        finally: image.close()
                    finally: bitmap.close()
                finally: page.close()
                pages.append({"page": number + 1, "imagePath": target.relative_to(root).as_posix()})
        return dict(result, status="ready_for_review", renderer="PDFium", pages=pages, pageCount=len(pages))
    except Exception as error:
        return dict(result, reason="pdf_page_render_failed", detail=str(error))


def validate_document(root, source, format_name):
    if source.stat().st_size > 128 * 1024 * 1024: raise ValueError("Document exceeds the 128 MiB local validation limit")
    before = hashlib.sha256(source.read_bytes()).hexdigest()
    report = {"sourceSha256": before, "structure": {"status": "not_checked"},
              "references": {"status": "not_checked"},
              "template": {"status": "not_checked", "reason": "No HTML/PDF template-comparison contract"},
              "visual": {"status": "not_checked"}}
    try:
        report["structure"], report["references"] = html_checks(source, root) if format_name == "html" else pdf_checks(source, root)
    except (ValueError, UnicodeError) as error:
        report["structure"] = {"status": "failed", "reason": str(error)}
    if report["structure"]["status"] != "passed":
        review = {"status": "unavailable", "reason": "structural_validation_failed", "visualVerified": False}
    elif format_name == "html":
        review = {"status": "unavailable", "reason": "isolated_html_renderer_not_configured", "visualVerified": False}
    else:
        review = render_pdf(root, source)
    if hashlib.sha256(source.read_bytes()).hexdigest() != before:
        raise ValueError("Document changed during validation or rendering")
    return {"sourcePath": source.relative_to(root).as_posix(), "validation": report, "review": review}
