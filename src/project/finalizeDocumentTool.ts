/** Build the managed local Markdown-to-HTML/PDF finalization tool. */
export function buildFinalizeDocumentTool(): string {
  return String.raw`#!/usr/bin/env python3
"""Create a local HTML or PDF delivery copy from a Markdown file under work/."""
import argparse
import html
import re
import shutil
import subprocess
import tempfile
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath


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


def inline(value):
    escaped = html.escape(value, quote=False)
    return re.sub(r"\[([^\]]+)\]\((https?://[^\s)]+)\)", r'<a href="\2">\1</a>', escaped)


def strip_managed_hebrew_html(markdown):
    content = re.sub(
        r"^\s*<!-- editorlm-hebrew-html-start -->.*?<!-- editorlm-hebrew-html-end -->\s*",
        "",
        markdown,
        count=1,
        flags=re.IGNORECASE | re.DOTALL,
    )
    leading_style = re.match(r"^\s*<style>(.*?)</style>\s*", content, flags=re.IGNORECASE | re.DOTALL)
    if leading_style and re.search(r"direction\s*:\s*rtl", leading_style.group(1), flags=re.IGNORECASE):
        content = content[leading_style.end():]
    content = re.sub(
        r"^\s*<div\b[^>]*\bdir=[\"']rtl[\"'][^>]*>\s*",
        "",
        content,
        count=1,
        flags=re.IGNORECASE,
    )
    return re.sub(r"\s*</div>\s*$", "", content, count=1, flags=re.IGNORECASE)


def markdown_html(markdown):
    blocks, paragraph, items = [], [], []
    def flush():
        nonlocal paragraph, items
        if paragraph:
            blocks.append("<p>" + "<br>".join(inline(line) for line in paragraph) + "</p>")
            paragraph = []
        if items:
            blocks.append("<ul>" + "".join("<li>" + inline(item) + "</li>" for item in items) + "</ul>")
            items = []
    for raw in markdown.splitlines():
        heading = re.match(r"^(#{1,6})\s+(.+)$", raw)
        bullet = re.match(r"^[-*+]\s+(.+)$", raw)
        quote = re.match(r"^>\s?(.+)$", raw)
        if heading:
            flush(); level = len(heading.group(1)); blocks.append(f"<h{level}>{inline(heading.group(2))}</h{level}>")
        elif bullet:
            if paragraph: flush()
            items.append(bullet.group(1))
        elif quote:
            flush(); blocks.append("<blockquote>" + inline(quote.group(1)) + "</blockquote>")
        elif not raw.strip():
            flush()
        else:
            if items: flush()
            paragraph.append(raw)
    flush()
    return "\n".join(blocks)


class Validator(HTMLParser):
    pass


def artifact_language(root):
    settings = root / ".editorlm" / "PROJECT_SETTINGS.md"
    if not settings.is_file():
        return "English"
    match = re.search(
        r"^artifact_language:\s*(English|Hebrew)\s*$",
        settings.read_text(encoding="utf-8"),
        flags=re.MULTILINE,
    )
    return match.group(1) if match else "English"


def make_html(markdown, title, language="English"):
    rtl = language == "Hebrew"
    body = markdown_html(strip_managed_hebrew_html(markdown))
    root_attributes = 'lang="he" dir="rtl"' if rtl else 'lang="en"'
    body_attributes = ' dir="rtl"' if rtl else ""
    blockquote_css = (
        "blockquote{border-right:3px solid #999;border-left:0;padding-right:1rem;padding-left:0;color:#444}"
        if rtl else
        "blockquote{border-left:3px solid #999;padding-left:1rem;color:#444}"
    )
    rtl_css = ""
    if rtl:
        rtl_css = (
            "html,body{direction:rtl!important;text-align:right!important}"
            "ul,ol{padding-right:2em!important;padding-left:0!important}"
            "@media print{html,body{direction:rtl!important;text-align:right!important}}"
        )
    document = f"<!doctype html><html {root_attributes}><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{html.escape(title)}</title><style>body{{font-family:system-ui,sans-serif;line-height:1.55;max-width:52rem;margin:3rem auto;padding:0 1rem}}{blockquote_css}a{{color:#0645ad}}{rtl_css}</style></head><body{body_attributes}>{body}</body></html>"
    parser = Validator(); parser.feed(document); parser.close()
    return document + "\n"


def soffice():
    candidates = [shutil.which("soffice"), shutil.which("soffice.exe")]
    candidates += [str(Path(root) / "LibreOffice" / "program" / "soffice.exe") for root in (Path.home() / "AppData" / "Local" / "Programs", Path("C:/Program Files"), Path("C:/Program Files (x86)"))]
    return next((candidate for candidate in candidates if candidate and Path(candidate).is_file()), None)


def main():
    parser = argparse.ArgumentParser(description="Create an HTML or PDF working deliverable from Markdown.")
    parser.add_argument("--project-root", default=".")
    parser.add_argument("--source", required=True, help="Markdown path beneath work/.")
    parser.add_argument("--output", required=True, help="HTML or PDF path beneath work/.")
    parser.add_argument("--format", required=True, choices=("html", "pdf"))
    args = parser.parse_args()
    root = Path(args.project_root).resolve()
    source = project_file(root, relative_work_path(args.source, ".md"))
    output = project_file(root, relative_work_path(args.output, "." + args.format))
    if not source.is_file(): raise ValueError(f"Markdown source does not exist: {args.source}")
    output.parent.mkdir(parents=True, exist_ok=True)
    rendered = make_html(source.read_text(encoding="utf-8"), source.stem, artifact_language(root))
    if args.format == "html":
        output.write_text(rendered, encoding="utf-8")
        return
    renderer = soffice()
    if not renderer:
        raise RuntimeError("PDF finalization requires LibreOffice/soffice. Repair or update the EditorLM installation.")
    with tempfile.TemporaryDirectory(prefix="editorlm-finalize-") as directory:
        intermediate = Path(directory) / (source.stem + ".html")
        intermediate.write_text(rendered, encoding="utf-8")
        result = subprocess.run([renderer, "--headless", "--convert-to", "pdf", "--outdir", directory, str(intermediate)], capture_output=True, text=True, timeout=60)
        produced = Path(directory) / (source.stem + ".pdf")
        if result.returncode != 0 or not produced.is_file() or not produced.read_bytes().startswith(b"%PDF-"):
            raise RuntimeError("LibreOffice could not create a valid PDF finalization output.")
        shutil.copyfile(produced, output)


if __name__ == "__main__":
    main()
`;
}
