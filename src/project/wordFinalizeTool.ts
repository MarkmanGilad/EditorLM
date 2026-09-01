/** Build the managed local Word HTML-to-DOCX finalization tool. */
export function buildWordFinalizeTool(): string {
  return String.raw`#!/usr/bin/env python3
"""Create a local DOCX from a work Markdown or HTML file, using Word when available."""
import argparse
import importlib.util
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath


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
            return "word/document.xml" in package.namelist() and "[Content_Types].xml" in package.namelist()
    except zipfile.BadZipFile:
        return False


def html_from_source(root, source, temporary):
    if source.suffix.lower() == ".html": return source
    html = temporary / (source.stem + ".html")
    temporary_name = ".editorlm-word-" + next(tempfile._get_candidate_names()) + ".html"
    result = subprocess.run([sys.executable, str(root / ".editorlm" / "tools" / "finalize-document.py"), "--project-root", str(root), "--source", source.relative_to(root).as_posix(), "--output", "work/" + temporary_name, "--format", "html"], capture_output=True, text=True)
    # The managed HTML finalizer publishes only under work/. Move its deterministic result to private temporary state.
    published = root / "work" / temporary_name
    if result.returncode != 0 or not published.is_file():
        raise RuntimeError("Pandoc could not create the intermediate HTML.")
    shutil.move(str(published), html)
    return html


def powershell_word(html_path, output, template, open_in):
    if os.name != "nt": raise RuntimeError("Microsoft Word automation is unavailable on this platform.")
    with tempfile.TemporaryDirectory(prefix="editorlm-word-") as directory:
        script = Path(directory) / "word.ps1"
        def quote(value): return "'" + str(value).replace("'", "''") + "'"
        template_value = "$null" if template is None else quote(template)
        leave_open = "$true" if open_in == "word" else "$false"
        script.write_text(f'''$ErrorActionPreference = 'Stop'
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
try {{
  if ({template_value} -ne $null) {{
    $document = $word.Documents.Add({template_value})
    $control = @($document.ContentControls | Where-Object {{ $_.Tag -eq 'EditorLMContent' }}) | Select-Object -First 1
    if ($control) {{ $range = $control.Range }} elseif ($document.Bookmarks.Exists('EDITORLM_CONTENT')) {{ $range = $document.Bookmarks.Item('EDITORLM_CONTENT').Range }} else {{ throw 'Template must contain EditorLMContent or EDITORLM_CONTENT.' }}
    $range.Text = ''
    $range.InsertFile({quote(html_path)})
  }} else {{ $document = $word.Documents.Open({quote(html_path)}) }}
  $document.SaveAs2({quote(output)}, 16)
  if ({leave_open}) {{ $word.Visible = $true; $document.Activate() }} else {{ $document.Close(); $word.Quit() }}
}} catch {{ if ($document) {{ $document.Close(0) }}; $word.Quit(); throw }}
''', encoding="utf-8")
        result = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)], capture_output=True, text=True, timeout=90)
        if result.returncode != 0: raise RuntimeError("Microsoft Word could not create the DOCX.")


def fallback(root, source, output, text):
    if source.suffix.lower() != ".md" or not (artifact_is_hebrew(root) or contains_hebrew(text)):
        raise RuntimeError("Microsoft Word is unavailable; the local fallback supports only Hebrew Markdown.")
    template = root / ".editorlm" / "templates" / "defaults" / "Hebrew-Template.docx"
    helper_path = root / ".editorlm" / "tools" / "build_hebrew_docx.py"
    spec = importlib.util.spec_from_file_location("editorlm_hebrew_docx", helper_path)
    helper = importlib.util.module_from_spec(spec); spec.loader.exec_module(helper)
    document = helper.open_template(template)
    helper.validate_filename_fields(document)
    helper.add_markdown(document, text)
    document.save(output)
    helper.validate_structure(template, output)


def main():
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
    try:
        if args.force_fallback: fallback(root, source, output, text)
        else:
            with tempfile.TemporaryDirectory(prefix="editorlm-word-") as directory:
                html = html_from_source(root, source, Path(directory))
                powershell_word(html, output, template, args.open_in)
    except Exception:
        if output.exists(): output.unlink()
        if args.force_fallback or os.name != "nt": raise
        fallback(root, source, output, text)
    if not is_valid_docx(output):
        if output.exists(): output.unlink()
        raise RuntimeError("DOCX validation failed.")
    print(output_relative.as_posix())


if __name__ == "__main__": main()
`;
}
