"""Bounded local deliverable link checks; never fetch URLs or execute content."""
from html.parser import HTMLParser
import hashlib
import os
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit
from urllib.request import url2pathname
import zipfile
import xml.etree.ElementTree as ET


class HtmlInventory(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tags = []; self.ids = []; self.links = []; self.base = False

    def handle_starttag(self, tag, attrs):
        self.tags.append(tag)
        attrs = dict(attrs)
        if attrs.get("id"): self.ids.append(attrs["id"])
        if tag == "a" and attrs.get("name") and attrs.get("name") != attrs.get("id"): self.ids.append(attrs["name"])
        if tag in ("a", "area") and "href" in attrs: self.links.append(attrs["href"])
        if tag == "base" and "href" in attrs: self.base = True

    handle_startendtag = handle_starttag


def check_local_reference(root, document, reference, anchor=None):
    def result(status, reason):
        return {"reference": reference, "anchor": anchor, "status": status, "reason": reason}
    if root is None or document is None:
        return result("not_checked", "No project context for target verification")
    if not isinstance(reference, str) or not reference or any(ord(c) < 32 for c in reference):
        return result("broken", "Empty or invalid link target")
    try:
        parts = urlsplit(reference)
    except ValueError:
        return result("broken", "Malformed link URL")
    if parts.scheme not in ("", "file") or parts.netloc not in ("", "localhost"):
        return result("not_checked", "External or application URL not opened")
    if parts.query:
        return result("not_checked", "Query-dependent navigation requires separate verification")
    if re.search(r"%(?![0-9a-fA-F]{2})", reference):
        return result("broken", "Malformed percent encoding")
    fragment = unquote(parts.fragment)
    if anchor is not None:
        if fragment and fragment != anchor:
            return result("broken", "Relationship fragment and separate anchor disagree")
        fragment = anchor
    path_text = url2pathname(parts.path) if parts.scheme == "file" else unquote(parts.path)
    if "\x00" in path_text or path_text.startswith(("\\\\", "//")):
        return result("not_checked", "Network or invalid local path not opened")
    base = Path(root).resolve()
    candidate = Path(path_text) if path_text else Path(document)
    if not candidate.is_absolute(): candidate = Path(document).parent / candidate
    candidate = Path(os.path.abspath(candidate))
    try:
        relative = candidate.relative_to(base)
    except ValueError:
        return result("not_checked", "Target outside active project not opened")
    # Do not follow links/junctions into another project or a network location.
    current = base
    for component in relative.parts:
        current = current / component
        if current.is_symlink() or getattr(current, "is_junction", lambda: False)():
            return result("not_checked", "Linked target requires separate verification")
    if not candidate.is_file(): return result("broken", "Local target file does not exist")
    if not fragment: return result("valid", "Local file exists; content and viewer navigation not verified")
    if not relative.parts or relative.parts[0] != "work":
        return result("not_checked", "Source fragment requires canonical source-location verification")
    if candidate.stat().st_size > 32 * 1024 * 1024:
        return result("not_checked", "Target exceeds local fragment-check size limit")
    before = hashlib.sha256(candidate.read_bytes()).hexdigest()
    try:
        suffix = candidate.suffix.lower()
        if suffix in (".html", ".htm"):
            parsed = HtmlInventory(); parsed.feed(candidate.read_text(encoding="utf-8-sig")); parsed.close()
            valid = parsed.ids.count(fragment) == 1
        elif suffix == ".pdf":
            from pypdf import PdfReader
            from pypdf.errors import PdfReadError
            if not re.fullmatch(r"page=[1-9][0-9]*", fragment):
                if fragment.startswith("page="): return result("broken", "PDF page fragment must be a positive integer")
                return result("not_checked", "Only an explicit PDF page fragment is supported")
            try:
                with candidate.open("rb") as stream:
                    reader = PdfReader(stream, strict=True)
                    if reader.is_encrypted: return result("not_checked", "Encrypted target not inspected")
                    valid = int(fragment[5:]) <= len(reader.pages)
            except PdfReadError:
                return result("broken", "Target PDF structure is invalid")
        elif suffix == ".docx":
            with zipfile.ZipFile(candidate) as archive:
                if sum(e.file_size for e in archive.infolist()) > 64 * 1024 * 1024:
                    return result("not_checked", "Target DOCX exceeds local XML limit")
                ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
                names = []
                for name in archive.namelist():
                    if re.fullmatch(r"word/(document|header\d+|footer\d+|footnotes|endnotes)\.xml", name):
                        names.extend(e.get(ns + "name") for e in ET.fromstring(archive.read(name)).iter(ns + "bookmarkStart"))
                valid = names.count(fragment) == 1
        else:
            return result("not_checked", "Target format fragment requires a format-specific checker")
    except (ValueError, UnicodeError, zipfile.BadZipFile, ET.ParseError):
        return result("broken", "Target content could not be parsed for its fragment")
    if hashlib.sha256(candidate.read_bytes()).hexdigest() != before:
        return result("not_checked", "Target changed during fragment verification")
    return result("valid" if valid else "broken", "Local target location exists; not evidence or click verification" if valid else "Missing, duplicate or out-of-range local target location")
