#!/usr/bin/env python3
"""Create a local HTML or PDF delivery copy from a Markdown file under work/."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path, PurePosixPath

# A nested Python process starts directly from this file. Windows may
# omit the script directory from sys.path when its full path is long.
if __name__ == '__main__' and sys.platform == 'win32':
    _tool_dir = str(Path(__file__).resolve().parent)
    if sys.path[:1] != [_tool_dir]:
        sys.path.insert(0, _tool_dir)

from project_layout import ARTIFACT_LANGUAGES, RTL_ARTIFACTS, artifact_language, existing_project_path
from runtime_guard import installed_component_version, verify_managed_runtime

verify_managed_runtime()


PANDOC_VERSION = "3.10.2"


def relative_work_path(value, suffix):
    if not isinstance(value, str) or "\\" in value or not value.strip():
        raise ValueError("Paths must be non-empty POSIX paths beneath work/.")
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or len(path.parts) < 2 or path.parts[0] != "work":
        raise ValueError("Paths must remain beneath work/.")
    if path.suffix.lower() != suffix:
        raise ValueError(f"Path must end in {suffix}: {value}")
    return path


def project_file(root, relative):
    target = (root / Path(*relative.parts)).resolve()
    try:
        target.relative_to(root)
    except ValueError as error:
        raise ValueError("Path escaped the active project.") from error
    return target


def strip_managed_hebrew_html(markdown):
    content = re.sub(r"^\s*<!-- editorlm-hebrew-html-start -->.*?<!-- editorlm-hebrew-html-end -->\s*", "", markdown, count=1, flags=re.IGNORECASE | re.DOTALL)
    leading_style = re.match(r"^\s*<style>(.*?)</style>\s*", content, flags=re.IGNORECASE | re.DOTALL)
    if leading_style and re.search(r"direction\s*:\s*rtl", leading_style.group(1), flags=re.IGNORECASE):
        content = content[leading_style.end():]
    content = re.sub(r"^\s*<div\b[^>]*\bdir=[\"']rtl[\"'][^>]*>\s*", "", content, count=1, flags=re.IGNORECASE)
    return re.sub(r"\s*</div>\s*$", "", content, count=1, flags=re.IGNORECASE)


def pandoc():
    candidates = [os.environ.get("EDITORLM_PANDOC"), shutil.which("pandoc")]
    candidates += [
        str(Path.home() / "AppData" / "Local" / "EditorLM" / "runtime" / f"pandoc-{PANDOC_VERSION}" / "pandoc.exe"),
        str(Path.home() / "Library" / "Application Support" / "EditorLM" / "runtime" / f"pandoc-{PANDOC_VERSION}" / "bin" / "pandoc"),
    ]
    if sys.platform == "linux":
        candidates.append(str(Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share") /
                              "EditorLM/runtime" / f"pandoc-{PANDOC_VERSION}" / "bin/pandoc"))
    executable = next((candidate for candidate in candidates if candidate and Path(candidate).is_file()), None)
    if not executable:
        raise RuntimeError("Pandoc is required for HTML and PDF finalization. Repair or update the EditorLM installation.")
    expected_version = installed_component_version(executable, "pandoc", PANDOC_VERSION)
    result = subprocess.run([executable, "--version"], capture_output=True, text=True, timeout=15)
    if result.returncode != 0 or not re.search(rf"^pandoc {re.escape(expected_version)}(?:\s|$)", result.stdout, flags=re.MULTILINE):
        raise RuntimeError(f"EditorLM requires Pandoc {expected_version}. Repair or update the EditorLM installation. " + result.stderr.strip())
    return executable


def soffice():
    candidates = [shutil.which("soffice"), shutil.which("soffice.exe")]
    candidates += [str(Path(root) / "LibreOffice" / "program" / "soffice.exe") for root in (Path.home() / "AppData" / "Local" / "Programs", Path("C:/Program Files"), Path("C:/Program Files (x86)"))]
    return next((candidate for candidate in candidates if candidate and Path(candidate).is_file()), None)


def html_template(language):
    rtl = language in RTL_ARTIFACTS
    html_attributes = f'lang="{ARTIFACT_LANGUAGES[language]}"' + (' dir="rtl"' if rtl else "")
    body_attributes = ' dir="rtl"' if rtl else ""
    blockquote_css = "blockquote{border-right:3px solid #999;border-left:0;padding-right:1rem;padding-left:0;color:#444}" if rtl else "blockquote{border-left:3px solid #999;padding-left:1rem;color:#444}"
    rtl_css = "html,body{direction:rtl!important;text-align:right!important}ul,ol{padding-right:2em!important;padding-left:0!important}@media print{html,body{direction:rtl!important;text-align:right!important}}" if rtl else ""
    return f'''<!doctype html>
<html {html_attributes}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>$title$</title><style>body{{font-family:system-ui,sans-serif;line-height:1.55;max-width:52rem;margin:3rem auto;padding:0 1rem}}{blockquote_css}a{{color:#0645ad}}{rtl_css}
h1,h2,h3,h4,h5,h6,p,li,th,td{{unicode-bidi:plaintext;text-align:start}}
pre,code,kbd,a.uri,a.email{{direction:ltr;unicode-bidi:isolate}}a{{overflow-wrap:anywhere}}
table{{border-collapse:collapse;margin-block:1.25rem;max-inline-size:100%;font-variant-numeric:tabular-nums}}
th,td{{padding:.45em clamp(.25rem,2vw,1rem);border-block-end:1px solid #cbd3dc;overflow-wrap:anywhere}}
th{{background:#f1f4f7;border-block-end-color:#8493a6}}tr{{break-inside:avoid}}
@media print{{body{{margin:0}}thead{{display:table-header-group}}}}</style></head>
<body{body_attributes}>$body$</body>
</html>
'''


def render_html(root, source, output):
    with tempfile.TemporaryDirectory(prefix="editorlm-finalize-") as directory:
        directory = Path(directory)
        clean_source = directory / source.name
        clean_source.write_text(strip_managed_hebrew_html(source.read_text(encoding="utf-8")), encoding="utf-8")
        template = directory / "editorlm.html"
        template.write_text(html_template(artifact_language(root)), encoding="utf-8")
        result = subprocess.run([
            pandoc(), str(clean_source), "--from=gfm-raw_html", "--to=html5", "--standalone",
            "--template", str(template), "--output", str(output), "--metadata", f"title={source.stem}",
        ], capture_output=True, text=True, timeout=60)
        if result.returncode != 0 or not output.is_file():
            raise RuntimeError("Pandoc could not create a valid HTML finalization output.")


def main():
    parser = argparse.ArgumentParser(description="Create an HTML or PDF working deliverable from Markdown with Pandoc.")
    parser.add_argument("--project-root", default=".")
    parser.add_argument("--source", required=True, help="Markdown path beneath work/.")
    parser.add_argument("--output", help="HTML or PDF path beneath work/ for creation only.")
    parser.add_argument("--mode", choices=("create", "validate"), default="create")
    parser.add_argument("--format", required=True, choices=("html", "pdf"))
    args = parser.parse_args()
    root = Path(args.project_root).resolve()
    if args.mode == "validate":
        if args.output is not None: raise ValueError("validate mode does not accept output")
        source = existing_project_path(root, relative_work_path(args.source, "." + args.format).as_posix())
        from document_validation import validate_document
        print(json.dumps(validate_document(root, source, args.format), ensure_ascii=True))
        return
    if args.output is None: raise ValueError("create mode requires output")
    source = existing_project_path(root, relative_work_path(args.source, ".md").as_posix())
    output = project_file(root, relative_work_path(args.output, "." + args.format))
    if not source.is_file(): raise ValueError(f"Markdown source does not exist: {args.source}")
    output.parent.mkdir(parents=True, exist_ok=True)
    if args.format == "html":
        render_html(root, source, output)
        return
    renderer = soffice()
    if not renderer: raise RuntimeError("PDF finalization requires LibreOffice/soffice. Repair or update the EditorLM installation.")
    with tempfile.TemporaryDirectory(prefix="editorlm-finalize-") as directory:
        intermediate = Path(directory) / (source.stem + ".html")
        render_html(root, source, intermediate)
        result = subprocess.run([renderer, "--headless", "--convert-to", "pdf", "--outdir", directory, str(intermediate)],
                                capture_output=True, text=True, timeout=60,
                                env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
        produced = Path(directory) / (source.stem + ".pdf")
        if result.returncode != 0 or not produced.is_file() or not produced.read_bytes().startswith(b"%PDF-"):
            raise RuntimeError("LibreOffice could not create a valid PDF finalization output.")
        shutil.copyfile(produced, output)


if __name__ == "__main__":
    main()
