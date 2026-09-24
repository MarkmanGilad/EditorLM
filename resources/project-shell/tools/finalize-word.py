#!/usr/bin/env python3
"""Create a local DOCX from a work Markdown or HTML file, using Word when available."""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath
from project_layout import existing_project_path
from runtime_guard import verify_managed_runtime

verify_managed_runtime()


PANDOC_VERSION = "3.10.2"


class WordUnavailable(RuntimeError):
    pass


def work_path(value, suffixes):
    path = PurePosixPath(value)
    if not isinstance(value, str) or "\\" in value or path.is_absolute() or ".." in path.parts or len(path.parts) < 2 or path.parts[0] != "work" or path.suffix.lower() not in suffixes:
        raise ValueError("Use a permitted path beneath work/.")
    return path


def project_path(root, path):
    result = (root / Path(*path.parts)).resolve()
    result.relative_to(root)
    return result


def contains_hebrew(text):
    return re.search(r"[\u0590-\u05ff\ufb1d-\ufb4f]", text) is not None


def artifact_is_hebrew(root):
    settings = root / ".editorlm" / "PROJECT_SETTINGS.md"
    return settings.is_file() and re.search(r"^artifact_language:\s*(Hebrew|he)\s*$", settings.read_text(encoding="utf-8"), re.MULTILINE) is not None


def default_template(root, text):
    if artifact_is_hebrew(root) or contains_hebrew(text):
        return root / ".editorlm" / "templates" / "defaults" / "Hebrew-Template.dotx"
    return None


def is_valid_docx(path):
    try:
        with zipfile.ZipFile(path) as package:
            if "word/document.xml" not in package.namelist() or "[Content_Types].xml" not in package.namelist():
                return False
            document = package.read("word/document.xml").decode("utf-8", errors="replace")
            # The managed browser-preview envelope must never appear as visible Word text.
            return "editorlm-hebrew-html-start" not in document and "editorlm-hebrew-html-end" not in document
    except zipfile.BadZipFile:
        return False


def strip_managed_hebrew_html(content):
    content = re.sub(r"^\\s*<!-- editorlm-hebrew-html-start -->.*?<!-- editorlm-hebrew-html-end -->\\s*", "", content, count=1, flags=re.IGNORECASE | re.DOTALL)
    content = re.sub(r"^\\s*<div\\b[^>]*\\bdir=[\"']rtl[\"'][^>]*>\\s*", "", content, count=1, flags=re.IGNORECASE)
    return re.sub(r"\\s*</div>\\s*$", "", content, count=1, flags=re.IGNORECASE)


def html_from_source(root, source, temporary):
    # Word COM can fail to resolve a temporary HTML filename containing Hebrew.
    # Keep the source filename intact and use an ASCII-only private import path.
    html = temporary / "input.html"
    if source.suffix.lower() == ".html":
        # Keep user-authored semantic HTML intact, but remove only EditorLM's Markdown-preview envelope.
        html.write_text(strip_managed_hebrew_html(source.read_text(encoding="utf-8")), encoding="utf-8")
        return html
    temporary_name = ".editorlm-word-" + next(tempfile._get_candidate_names()) + ".html"
    result = subprocess.run([sys.executable, str(root / ".editorlm" / "tools" / "finalize-document.py"), "--project-root", str(root), "--source", source.relative_to(root).as_posix(), "--output", "work/" + temporary_name, "--format", "html"], capture_output=True, text=True)
    # The managed HTML finalizer publishes only under work/. Move its deterministic result to private temporary state.
    published = root / "work" / temporary_name
    if result.returncode != 0 or not published.is_file():
        raise RuntimeError("Pandoc could not create the intermediate HTML: " + result.stderr.strip())
    shutil.move(str(published), html)
    return html


def powershell_word(html_path, output, template):
    if os.name != "nt": raise WordUnavailable("Microsoft Word automation is unavailable on this platform.")
    with tempfile.TemporaryDirectory(prefix="editorlm-word-") as directory:
        script = Path(directory) / "word.ps1"
        def quote(value): return "'" + str(value).replace("'", "''") + "'"
        template_value = "$null" if template is None else quote(template)
        script.write_text(f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {{ $word = New-Object -ComObject Word.Application }} catch {{ [Console]::Error.WriteLine('EDITORLM_WORD_UNAVAILABLE: ' + $_.Exception.Message); exit 30 }}
$word.Visible = $false
$word.DisplayAlerts = 0
try {{
  # Open the file as HTML first. Word parses semantic HTML here; it is never inserted as plain text.
  $import = $word.Documents.Open({quote(html_path)}, $false, $true)
  if ({template_value} -ne $null) {{
    $document = $word.Documents.Add({template_value})
    $control = @($document.ContentControls | Where-Object {{ $_.Tag -eq 'EditorLMContent' }}) | Select-Object -First 1
    if ($control) {{ $range = $control.Range }} elseif ($document.Bookmarks.Exists('EDITORLM_CONTENT')) {{ $range = $document.Bookmarks.Item('EDITORLM_CONTENT').Range }} else {{ throw 'Template has no single insertion marker. Use prepare_template to create an editable copy, fill its regions with native document tools, then render_only to validate and review it.' }}
    $range.Text = ''
    $range.FormattedText = $import.Content.FormattedText
  }} else {{ $document = $import; $import = $null }}
  # Explicit primitive types prevent Windows PowerShell from passing a wrapped PSObject to COM.
  [string]$savePath = {quote(output)}
  [int]$saveFormat = 16
  $document.SaveAs2([ref]$savePath, [ref]$saveFormat)
  if ($import) {{ $import.Close(0) }}
  $document.Close(0)
  $word.Quit()
}} catch {{ if ($import) {{ $import.Close(0) }}; if ($document) {{ $document.Close(0) }}; $word.Quit(); throw }}
''', encoding="utf-8-sig")
        result = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
        if result.returncode == 30:
            raise WordUnavailable("Microsoft Word is unavailable or automation access was denied.")
        if result.returncode != 0:
            raise RuntimeError("Microsoft Word could not import the HTML and create the DOCX: " + result.stderr.strip())


def pandoc():
    candidates = [os.environ.get("EDITORLM_PANDOC"), shutil.which("pandoc")]
    candidates += [str(Path.home() / "AppData" / "Local" / "EditorLM" / "runtime" / f"pandoc-{PANDOC_VERSION}" / "pandoc.exe")]
    executable = next((candidate for candidate in candidates if candidate and Path(candidate).is_file()), None)
    if not executable:
        raise RuntimeError("Microsoft Word is unavailable and Pandoc is required for the DOCX fallback. Repair or update the EditorLM installation.")
    result = subprocess.run([executable, "--version"], capture_output=True, text=True, timeout=15)
    if result.returncode != 0 or not re.search(rf"^pandoc {re.escape(PANDOC_VERSION)}(?:\s|$)", result.stdout, flags=re.MULTILINE):
        raise RuntimeError(f"EditorLM requires Pandoc {PANDOC_VERSION}. Repair or update the EditorLM installation.")
    return executable


def fallback(root, html, output, text, selected_template=None):
    template = selected_template or root / ".editorlm" / "templates" / "defaults" / "Hebrew-Template.docx"
    command = [pandoc(), str(html), "--from=html", "--to=docx", "--output", str(output)]
    if selected_template is not None or artifact_is_hebrew(root) or contains_hebrew(text):
        if not template.is_file(): raise RuntimeError("The managed Hebrew DOCX template is missing.")
        command += ["--reference-doc", str(template)]
    result = subprocess.run(command, capture_output=True, text=True, timeout=90)
    if result.returncode != 0 or not is_valid_docx(output):
        raise RuntimeError("Pandoc could not create a valid DOCX fallback.")


def open_in_word(path):
    if os.name != "nt": return
    with tempfile.TemporaryDirectory(prefix="editorlm-word-open-") as directory:
        script = Path(directory) / "open-word.ps1"
        def quote(value): return "'" + str(value).replace("'", "''") + "'"
        script.write_text(f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {{ $word = New-Object -ComObject Word.Application }} catch {{ exit 30 }}
$word.Visible = $true
$document = $word.Documents.Open({quote(path)})
$document.Activate()
''', encoding="utf-8-sig")
        result = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
        if result.returncode != 0: raise RuntimeError("The DOCX was created, but Word could not open it for viewing.")


def export_word_pdf(source, output):
    if os.name != "nt":
        return "word_unavailable_on_platform"
    def quote(value): return "'" + str(value).replace("'", "''") + "'"
    with tempfile.TemporaryDirectory(prefix="editorlm-word-render-") as directory:
        script = Path(directory) / "render.ps1"
        script.write_text(f'''$ErrorActionPreference = 'Stop'
$word = $null; $document = $null
try {{ $word = New-Object -ComObject Word.Application }} catch {{ exit 30 }}
try {{
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $word.AutomationSecurity = 3
  $document = $word.Documents.Open({quote(source)}, $false, $true, $false)
  $document.ExportAsFixedFormat({quote(output)}, 17)
}} finally {{
  if ($document) {{ $document.Close(0) }}
  if ($word) {{ $word.Quit() }}
}}
''', encoding="utf-8-sig")
        try:
            result = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)], capture_output=True, timeout=60)
        except subprocess.TimeoutExpired:
            return "word_pdf_export_timeout"
        if result.returncode == 30: return "word_unavailable"
        if result.returncode != 0 or not output.is_file(): return "word_pdf_export_failed"
    return None


def render_for_review(root, source):
    """Produce review artifacts; never claim that their contents were inspected."""
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    base = project_path(root, PurePosixPath(".editorlm/tmp/word-review"))
    base.mkdir(parents=True, exist_ok=True)
    directory = Path(tempfile.mkdtemp(prefix=digest[:12] + "-", dir=base))
    pdf = directory / "document.pdf"
    result = {"status": "unavailable", "sourceSha256": digest, "visualVerified": False}
    error = export_word_pdf(source, pdf)
    if error:
        result["reason"] = error
        return result
    result["renderer"] = "Microsoft Word"
    result["pdfPath"] = pdf.relative_to(root).as_posix()
    try:
        import pypdfium2 as pdfium
        with pdfium.PdfDocument(str(pdf)) as document:
            pages = []
            for number in range(len(document)):
                page = document[number]
                try:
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
        if not pages: raise ValueError("empty_pdf")
    except ImportError:
        result["reason"] = "pdf_page_renderer_missing"
        return result
    except Exception:
        result["reason"] = "pdf_page_render_failed"
        return result
    result.update(status="ready_for_review", pages=pages, pageCount=len(pages))
    return result


def prepare_template(root, source, output_relative):
    """Create an editable copy, without guessing destinations or changing original parts."""
    if source.suffix.lower() == ".dot":
        raise ValueError("EDITORLM_WORD_DIAGNOSTIC word_template_dot_requires_conversion")
    if source.suffix.lower() not in (".dotx", ".docx") or not is_valid_docx(source):
        raise ValueError("Template preparation requires a valid DOTX or DOCX file.")
    output = project_path(root, work_path(output_relative, {".docx"}))
    if output.exists():
        raise ValueError("Output already exists; choose a new DOCX filename.")
    template_type = b"application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml"
    document_type = b"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
    original_hash = hashlib.sha256(source.read_bytes()).hexdigest()
    with tempfile.TemporaryDirectory(prefix="editorlm-template-") as directory:
        staged = Path(directory) / "working.docx"
        with zipfile.ZipFile(source) as original, zipfile.ZipFile(staged, "w") as copy:
            for entry in original.infolist():
                data = original.read(entry)
                if entry.filename == "[Content_Types].xml":
                    data = data.replace(template_type, document_type)
                copy.writestr(entry, data)
        if not is_valid_docx(staged):
            raise ValueError("Template preparation did not produce a valid DOCX.")
        if hashlib.sha256(source.read_bytes()).hexdigest() != original_hash:
            raise ValueError("Template changed during preparation; retry with the current template.")
        output.parent.mkdir(parents=True, exist_ok=True)
        # Exclusive creation protects an existing working document, including concurrent saves.
        with output.open("xb") as target, staged.open("rb") as prepared:
            shutil.copyfileobj(prepared, target)
    return {"status": "prepared_for_editing", "outputPath": output_relative,
            "templateSha256": original_hash, "visualVerified": False,
            "nextAction": "Inspect this working copy with native document tools and fill the appropriate paragraphs/tables using the approved content. No markers are required. Then call render_only with this DOCX and the original template; inspect every rendered page before delivery."}


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except AttributeError:
        pass
    parser = argparse.ArgumentParser(description="Create a DOCX from Markdown or HTML with local Word automation.")
    parser.add_argument("--project-root", default=".")
    parser.add_argument("--source", required=True)
    parser.add_argument("--output")
    parser.add_argument("--template")
    parser.add_argument("--open-in", choices=("none", "vscode", "word"), default="word")
    parser.add_argument("--force-fallback", action="store_true")
    parser.add_argument("--prepare-template", action="store_true", help="Copy source DOTX/DOCX to an editable work DOCX without requiring markers.")
    parser.add_argument("--render-only", action="store_true", help="Render an existing work DOCX without modifying it.")
    args = parser.parse_args(); root = Path(args.project_root).resolve()
    if args.prepare_template:
        if args.render_only or args.force_fallback or args.template or not args.output:
            raise ValueError("prepare-template requires source template and output only; it cannot be combined with render-only or fallback.")
        template = existing_project_path(root, args.source)
        print(json.dumps(prepare_template(root, template, args.output), ensure_ascii=False))
        return
    source = existing_project_path(root, work_path(args.source, {".docx"} if args.render_only else {".md", ".html"}).as_posix())
    if not source.is_file(): raise ValueError("Source does not exist.")
    if args.render_only:
        if args.output or args.force_fallback: raise ValueError("render-only accepts source, optional template and open-in only.")
        if not is_valid_docx(source): raise ValueError("Source is not a valid DOCX.")
        from docx_validation import validate_docx
        template = existing_project_path(root, args.template) if args.template else None
        if template is not None and template.suffix.lower() not in (".docx", ".dotx"):
            raise ValueError("Validation templates must be DOCX or DOTX files.")
        validation = validate_docx(source, template, root)
        failed = any(item.get("status") == "failed" for item in validation.values() if isinstance(item, dict))
        review = ({"status": "unavailable", "reason": "structural_validation_failed", "visualVerified": False}
                  if failed else render_for_review(root, source))
        if hashlib.sha256(source.read_bytes()).hexdigest() != validation["sourceSha256"]:
            raise ValueError("DOCX changed during review rendering.")
        viewing = {"requested": args.open_in, "status": "not_opened"}
        if args.open_in == "word":
            try:
                open_in_word(source)
                viewing["status"] = "opened" if os.name == "nt" else "unavailable"
            except RuntimeError: viewing["status"] = "failed"
        print(json.dumps({"outputPath": args.source, "validation": validation, "review": review, "viewing": viewing}, ensure_ascii=False))
        return
    output_relative = work_path(args.output, {".docx"}) if args.output else PurePosixPath(args.source.removesuffix(".delivery.md") + ".docx") if args.source.endswith(".delivery.md") else PurePosixPath(args.source).with_suffix(".docx")
    output = project_path(root, output_relative)
    if output.exists(): raise ValueError("Output already exists; choose a new DOCX filename.")
    text = source.read_text(encoding="utf-8")
    template = existing_project_path(root, args.template) if args.template else default_template(root, text)
    if template is not None and template.suffix.lower() == ".dot":
        raise ValueError("EDITORLM_WORD_DIAGNOSTIC word_template_dot_requires_conversion")
    if template is not None and (template.suffix.lower() != ".dotx" or not template.is_file()): raise ValueError("Word templates must be existing DOTX files.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="editorlm-word-") as directory:
        temporary = Path(directory)
        html = html_from_source(root, source, temporary)
        staged = temporary / "finalized.docx"
        if args.force_fallback:
            fallback(root, html, staged, text, template)
        else:
            try:
                powershell_word(html, staged, template)
            except WordUnavailable:
                fallback(root, html, staged, text, template)
        if not is_valid_docx(staged):
            raise RuntimeError("DOCX validation failed; no output was published.")
        from docx_creation import normalize_generated_docx
        normalize_generated_docx(staged, template)
        from docx_validation import validate_docx
        validation = validate_docx(staged, template, root, output)
        failures = {name: item for name, item in validation.items()
                    if isinstance(item, dict) and item.get("status") == "failed"}
        if failures:
            raise RuntimeError("DOCX validation failed; no output was published: " + json.dumps(failures, ensure_ascii=False))
        shutil.move(str(staged), output)
    review = render_for_review(root, output)
    if hashlib.sha256(output.read_bytes()).hexdigest() != validation["sourceSha256"]:
        raise ValueError("DOCX changed during review rendering.")
    viewing = {"requested": args.open_in, "status": "not_opened"}
    if args.open_in == "word":
        try:
            open_in_word(output)
            viewing["status"] = "opened" if os.name == "nt" else "unavailable"
        except RuntimeError:
            viewing["status"] = "failed"
    print(json.dumps({"outputPath": output_relative.as_posix(), "validation": validation, "review": review, "viewing": viewing}, ensure_ascii=False))


if __name__ == "__main__": main()
