/** Build the managed local Word HTML-to-DOCX finalization tool. */
export function buildWordFinalizeTool(): string {
  return String.raw`#!/usr/bin/env python3
"""Create a local DOCX from a work Markdown or HTML file, using Word when available."""
import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath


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
    return settings.is_file() and re.search(r"^artifact_language:\s*Hebrew\s*$", settings.read_text(encoding="utf-8"), re.MULTILINE) is not None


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
    if ($control) {{ $range = $control.Range }} elseif ($document.Bookmarks.Exists('EDITORLM_CONTENT')) {{ $range = $document.Bookmarks.Item('EDITORLM_CONTENT').Range }} else {{ throw 'Template must contain EditorLMContent or EDITORLM_CONTENT.' }}
    $range.Text = ''
    $range.FormattedText = $import.Content.FormattedText
  }} else {{ $document = $import; $import = $null }}
  $document.SaveAs2({quote(output)}, 16)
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
    if result.returncode != 0 or not re.search(rf"^pandoc {re.escape(PANDOC_VERSION)}(?:\\s|$)", result.stdout, flags=re.MULTILINE):
        raise RuntimeError(f"EditorLM requires Pandoc {PANDOC_VERSION}. Repair or update the EditorLM installation.")
    return executable


def fallback(root, html, output, text):
    template = root / ".editorlm" / "templates" / "defaults" / "Hebrew-Template.docx"
    command = [pandoc(), str(html), "--from=html", "--to=docx", "--output", str(output)]
    if artifact_is_hebrew(root) or contains_hebrew(text):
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
    args = parser.parse_args(); root = Path(args.project_root).resolve()
    source = project_path(root, work_path(args.source, {".md", ".html"}))
    if not source.is_file(): raise ValueError("Source does not exist.")
    output_relative = work_path(args.output, {".docx"}) if args.output else PurePosixPath(args.source).with_suffix(".docx")
    output = project_path(root, output_relative)
    if output.exists(): raise ValueError("Output already exists; choose a new DOCX filename.")
    text = source.read_text(encoding="utf-8")
    template = Path(args.template).resolve() if args.template else default_template(root, text)
    if template is not None and (template.suffix.lower() != ".dotx" or not template.is_file()): raise ValueError("Word templates must be existing DOTX files.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="editorlm-word-") as directory:
        temporary = Path(directory)
        html = html_from_source(root, source, temporary)
        staged = temporary / "finalized.docx"
        if args.force_fallback:
            fallback(root, html, staged, text)
        else:
            try:
                powershell_word(html, staged, template)
            except WordUnavailable:
                fallback(root, html, staged, text)
        if not is_valid_docx(staged):
            raise RuntimeError("DOCX validation failed; no output was published.")
        shutil.move(str(staged), output)
    if args.open_in == "word": open_in_word(output)
    print(output_relative.as_posix())


if __name__ == "__main__": main()
`;
}
