"""Picture edits for work documents without reconstructing the rest of the package.

The target is a drawing occurrence, never the underlying (often shared) media file.
Image changes use a separate atomic call so an unrelated chart, theme, macro, or
animation doesn't pass through a general document writer.
"""
from copy import deepcopy
from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO
import math
import os
from pathlib import Path
import posixpath
import re
import stat
import unicodedata
from urllib.parse import unquote
from uuid import uuid4
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile

from lxml import etree as xml

from office_word_ooxml import AUTHOR, DELETED_CONTAINERS, OfficeEditError, nearest, w

DRAWING = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
PPT = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
WP = "{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}"
SHEET = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
XDR = "{http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing}"
RELATIONSHIPS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
R = "{" + RELATIONSHIPS + "}"
RELS = "{http://schemas.openxmlformats.org/package/2006/relationships}"
CT = "{http://schemas.openxmlformats.org/package/2006/content-types}"
MAX_IMAGE = 32 * 1024 * 1024
MAX_PACKAGE = 100 * 1024 * 1024
EMU_PER_POINT = 12700
PICTURE_OPS = ("replace_image", "add_image")


def invalid(message):
    raise OfficeEditError("office_image_invalid", message)


def changed():
    raise OfficeEditError("office_image_changed", "The picture or document has changed. Read it again before editing the same file.")


def picture_input(root, relative):
    """Snapshot a supplied project image, refusing links, devices, streams and network paths."""
    from PIL import Image
    value = unicodedata.normalize("NFC", relative).replace("\\", "/") if isinstance(relative, str) else ""
    parts = value.split("/")
    if (len(parts) < 2 or not (parts[0] in {"work", "sources"} or parts[:2] == [".editorlm", "tmp"])
            or any(p in ("", ".", "..") or ":" in p or "\0" in p or p.rstrip(". ") != p for p in parts)):
        invalid("Use a project-relative image in work/, sources/ or .editorlm/tmp/.")
    root = root.resolve()
    path = root
    try:
        for part in parts:
            path /= part
            if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
                invalid("Linked files and directories are not supported.")
        info = path.stat()
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= MAX_IMAGE
                or path.resolve() != path):
            invalid("Use an ordinary local picture of at most 32 MB.")
        with path.open("rb") as handle:
            if not os.path.samestat(info, os.fstat(handle.fileno())):
                changed()
            data = handle.read(MAX_IMAGE + 1)
        if len(data) != info.st_size:
            changed()
        with Image.open(BytesIO(data), formats=("PNG", "JPEG")) as source:
            if source.width * source.height > 50_000_000 or getattr(source, "n_frames", 1) != 1:
                invalid("Use a single PNG or JPEG of up to 50 megapixels.")
            suffix = "png" if source.format == "PNG" else "jpeg"
            size = source.size
            source.verify()
        with Image.open(BytesIO(data), formats=("PNG", "JPEG")) as source:
            source.load()
    except (OSError, SyntaxError, ValueError, Image.DecompressionBombError, OverflowError) as error:
        raise OfficeEditError("office_image_invalid", "Use a readable local PNG or JPEG file.") from error
    return data, suffix, size


def rels_name(part):
    folder, name = posixpath.split(part)
    return posixpath.join(folder, "_rels", name + ".rels")


def resolve(part, rel):
    if rel is None or rel.get("TargetMode", "Internal") != "Internal":
        return None
    target = unquote(rel.get("Target", ""))
    if not target or "\\" in target or ":" in target:
        return None
    return posixpath.normpath(posixpath.join(posixpath.dirname(part), target)).lstrip("/")


def read_xml(data):
    element = xml.fromstring(data, parser=xml.XMLParser(resolve_entities=False, no_network=True))
    if element.getroottree().docinfo.doctype:
        invalid("The document contains an unsupported XML declaration.")
    return element


def positive_points(value):
    return round(int(value) / EMU_PER_POINT, 3) if value and value.isdigit() else None


def drawing_info(blip):
    """Names and dimensions let a caller distinguish several pictures even on the same page."""
    owner = nearest(blip, {PPT + "pic", PPT + "sp", WP + "inline", WP + "anchor", XDR + "pic", XDR + "sp"}, None)
    if owner is None:
        return {}
    item = {}
    props = owner.find(WP + "docPr") if owner.tag.startswith(WP) else owner.find("./*/{*}cNvPr")
    if props is not None:
        item["name"] = props.get("name", "")[:250]
        if props.get("descr"):
            item["alt"] = props.get("descr")[:500]
        if props.get("id", "").isdigit():
            item["shape"] = int(props.get("id"))
    extent = owner.find(WP + "extent") if owner.tag.startswith(WP) else owner.find("./*/" + DRAWING + "xfrm/" + DRAWING + "ext")
    if extent is not None:
        item.update(width=positive_points(extent.get("cx")), height=positive_points(extent.get("cy")))
    if owner.tag.startswith(XDR):
        start = owner.getparent().find(XDR + "from")
        if start is not None:
            for key in ("row", "col"):
                number = start.findtext(XDR + key, "")
                if number.isdigit():
                    item[key] = int(number) + 1
    return item


class PicturePackage:
    def __init__(self, path, kind):
        self.path = path
        self.kind = kind
        if path.stat().st_size > MAX_PACKAGE:
            raise OfficeEditError("office_file_too_large", "Documents over 100 MB are not edited by EditorLM.")
        self.original = path.read_bytes()
        self.version = sha256(self.original).hexdigest()
        self.parts, self.modified, self.new, self.removed = {}, set(), {}, set()
        self.images, self.slides, self.size = {}, {}, {}
        self.obsolete = {}
        self.changes = []
        with ZipFile(BytesIO(self.original)) as source:
            self.names = set(source.namelist())
            if len(self.names) != len(source.infolist()) or sum(p.file_size for p in source.infolist()) > 768 * 1024 * 1024:
                invalid("The package has duplicate parts or exceeds the expanded document limit.")
            self._scan(source)

    def _part(self, source, name):
        if name not in self.parts:
            if source.getinfo(name).file_size > 64 * 1024 * 1024:
                invalid("The document contains an oversized drawing part.")
            self.parts[name] = read_xml(source.read(name))
        return self.parts[name]

    def _rels(self, source, part):
        name = rels_name(part)
        if name not in self.names:
            return {}
        return {rel.get("Id"): rel for rel in self._part(source, name)}

    def _drawings(self, source):
        if self.kind == "word":
            for part in sorted(self.names):
                if re.fullmatch(r"word/(?:document|header\d+|footer\d+)\.xml", part):
                    yield part, {"section": posixpath.basename(part)[:-4]}
        elif self.kind == "powerpoint":
            main = "ppt/presentation.xml"
            root, rels = self._part(source, main), self._rels(source, main)
            size = root.find(PPT + "sldSz")
            if size is not None:
                self.size = {"width": positive_points(size.get("cx")), "height": positive_points(size.get("cy"))}
            for index, slide in enumerate(root.iter(PPT + "sldId"), 1):
                part = resolve(main, rels.get(slide.get(R + "id")))
                if part in self.names and slide.get("id", "").isdigit():
                    identifier = int(slide.get("id"))
                    self.slides[identifier] = part
                    yield part, {"slide": identifier, "index": index}
        else:
            main = "xl/workbook.xml"
            sheets = self._rels(source, main)
            for sheet in self._part(source, main).iter(SHEET + "sheet"):
                part = resolve(main, sheets.get(sheet.get(R + "id")))
                if part not in self.names:
                    continue
                for rel in self._rels(source, part).values():
                    if rel.get("Type") != RELATIONSHIPS + "/drawing":
                        continue
                    drawing = resolve(part, rel)
                    if drawing in self.names:
                        yield drawing, {"sheet": sheet.get("name")}

    def _scan(self, source):
        checksums = {}
        for part, location in self._drawings(source):
            media = self._rels(source, part)
            if not any(rel.get("Type") == RELATIONSHIPS + "/image" for rel in media.values()):
                continue
            root = self._part(source, part)
            paragraphs = {}
            if part == "word/document.xml":
                paragraphs = {p: n for n, p in enumerate((p for p in root.iter(w("p"))
                              if nearest(p, {w("txbxContent")}, root) is None), 1)}
            for blip in root.iter(DRAWING + "blip"):
                if nearest(blip, DELETED_CONTAINERS, root) is not None:
                    continue
                rel = media.get(blip.get(R + "embed"))
                target = resolve(part, rel)
                if target not in self.names or rel.get("Type") != RELATIONSHIPS + "/image":
                    continue
                if target not in checksums:
                    checksums[target] = sha256(source.read(target)).hexdigest()
                key = f"pic-{len(self.images) + 1}-{self.version[:24]}"
                item = dict(location, image_id=key, expected_image=checksums[target], **drawing_info(blip))
                paragraph = nearest(blip, {w("p")}, root)
                if paragraph in paragraphs:
                    item["paragraph"] = paragraphs[paragraph]
                self.images[key] = (item, part, blip, rel, target)

    def inventory(self):
        result = {"images": [row[0] for row in self.images.values()], "image_version": self.version}
        if self.kind == "powerpoint":
            result.update(slideSize=self.size, slideIds=list(self.slides))
        return result

    def _attach(self, part, data, suffix):
        """Always allocate a new relationship. Existing drawings may share both rId and media."""
        target = part.split("/")[0] + "/media/editorlm-" + sha256(data).hexdigest() + "." + suffix
        if target in self.names:
            with ZipFile(BytesIO(self.original)) as archive:
                if archive.read(target) != data:
                    invalid("A media name is already used by a different embedded object.")
        else:
            self.new[target] = data
        types = self.parts["[Content_Types].xml"]
        mime = "image/" + suffix
        if not any(k.get("Extension", "").lower() == suffix and k.get("ContentType") == mime for k in types):
            if not any(k.get("PartName") == "/" + target for k in types):
                xml.SubElement(types, CT + "Override", PartName="/" + target, ContentType=mime)
                self.modified.add("[Content_Types].xml")
        name = rels_name(part)
        if name not in self.parts:
            self.parts[name] = xml.Element(RELS + "Relationships", nsmap={None: RELS[1:-1]})
        rels = self.parts[name]
        rid = "rIdElm" + uuid4().hex
        xml.SubElement(rels, RELS + "Relationship", Id=rid, Type=RELATIONSHIPS + "/image",
                       Target=posixpath.relpath(target, posixpath.dirname(part)))
        self.modified.update((part, name))
        return rid

    def _discard_unused(self, source):
        # Remove only media made unreachable by this edit. Keep references from
        # another slide, shape, notes, header, sheet or tracked Word deletion.
        candidates = set()
        for (part, identifier), (rel, target) in self.obsolete.items():
            if any(identifier in element.attrib.values() for element in self.parts[part].iter()):
                continue
            self.parts[rels_name(part)].remove(rel)
            if re.fullmatch(r"(?:ppt|word|xl)/media/[^/]+", target):
                candidates.add(target)
        if not candidates:
            return
        for name in self.names.union(self.modified):
            if name.endswith(".rels"):
                part = name.replace("/_rels/", "/")[:-5] if name != "_rels/.rels" else ""
                for rel in self._part(source, name):
                    candidates.discard(resolve(part, rel))
        types = self.parts["[Content_Types].xml"]
        for entry in list(types):
            if entry.get("PartName", "").lstrip("/") in candidates:
                types.remove(entry)
                self.modified.add("[Content_Types].xml")
        self.removed = candidates


    def _track_word(self, part, blip):
        """Keep the previous image inside a Word deletion so rejecting restores it."""
        root = self.parts[part]
        if part != "word/document.xml":
            raise OfficeEditError("office_image_tracking", "Word header/footer changes cannot be tracked here. Use Word, or request an untracked edit of this picture.")
        drawing = nearest(blip, {w("drawing")}, root)
        run = drawing.getparent() if drawing is not None else None
        if run is None or run.tag != w("r") or len(list(drawing.iter(DRAWING + "blip"))) != 1:
            raise OfficeEditError("office_image_tracking", "This drawing cannot be revised safely as a single picture.")
        insertion = nearest(run, {w("ins"), w("moveTo")}, root)
        if insertion is not None:
            if insertion.tag == w("ins") and insertion.get(w("author")) == AUTHOR:
                return blip
            raise OfficeEditError("office_image_tracking", "The picture is part of another author's pending revision. Review that change in Word first.")
        if run.getparent().tag not in (w("p"), w("hyperlink"), w("sdtContent")):
            raise OfficeEditError("office_image_tracking", "This Word drawing is in a protected or complex container.")
        next_id = 1 + max((int(n.get(w("id"))) for n in root.iter() if n.get(w("id"), "").isdigit()), default=0)
        stamp = {w("author"): AUTHOR, w("date"): datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
        deletion = xml.Element(w("del"), {**stamp, w("id"): str(next_id)})
        addition = xml.Element(w("ins"), {**stamp, w("id"): str(next_id + 1)})
        # A single run can contain ordinary text on either side of the picture.
        # Split at the drawing, never track or duplicate the surrounding text.
        prefix, suffix, removed, inserted = (xml.Element(w("r"), dict(run.attrib)) for _ in range(4))
        destination = prefix
        for child in list(run):
            if child.tag == w("rPr"):
                for section in (prefix, suffix, removed, inserted):
                    section.append(deepcopy(child))
            elif child is drawing:
                removed.append(child)
                copy = deepcopy(child)
                inserted.append(copy)
                destination = suffix
            else:
                destination.append(child)
        deletion.append(removed)
        addition.append(inserted)
        if any(node.tag != w("rPr") for node in prefix):
            run.addprevious(prefix)
        run.addprevious(deletion)
        run.addprevious(addition)
        if any(node.tag != w("rPr") for node in suffix):
            run.addprevious(suffix)
        run.getparent().remove(run)
        fresh = 1 + max((int(node.get("id")) for node in root.iter(WP + "docPr") if node.get("id", "").isdigit()), default=0)
        for node in copy.iter(WP + "docPr"):
            node.set("id", str(fresh))
            fresh += 1
        for node in copy.iter():
            for attr in list(node.attrib):
                if attr.endswith(("}anchorId", "}editId")):
                    node.set(attr, uuid4().hex[:8].upper())
        return next(copy.iter(DRAWING + "blip"))

    def _replace(self, operation, picture, track):
        identifier = operation.get("image_id")
        if not isinstance(identifier, str) or identifier not in self.images:
            changed()
        item, part, blip, rel, old = self.images[identifier]
        if operation.get("expected_image") != item["expected_image"]:
            changed()
        for field in ("slide", "shape", "sheet", "paragraph"):
            if field in operation and operation[field] != item.get(field):
                changed()
        data, suffix, _ = picture
        if sha256(data).hexdigest() == item["expected_image"]:
            return
        if self.kind == "word" and track:
            blip = self._track_word(part, blip)
        # A raster fallback can point to an SVG or an original uncompressed picture
        # via a separate extension. Do not let Office redisplay the old media.
        for ext in list(blip.findall(DRAWING + "extLst/" + DRAWING + "ext")):
            if any(node.get(R + "embed") or node.get(R + "link") for node in ext.iter()):
                ext.getparent().remove(ext)
        blip.attrib.pop(R + "link", None)
        blip.set(R + "embed", self._attach(part, data, suffix))
        self.obsolete[(part, rel.get("Id"))] = (rel, old)
        self.changes.append("replace_image")

    def _add(self, source, operation, picture):
        if self.kind != "powerpoint":
            raise OfficeEditError("office_operation_unknown", "add_image is available for a PowerPoint slide.")
        slide = operation.get("slide")
        if not isinstance(slide, int) or slide not in self.slides or operation.get("image_version") != self.version:
            changed()
        data, suffix, (width, height) = picture
        x, y, box_w, box_h = (operation.get(k) for k in ("left", "top", "width", "height"))
        if (not all(type(v) in (float, int) and 0 <= v <= 100000 and math.isfinite(v) for v in (x, y, box_w, box_h))
                or min(box_w, box_h) < 1 or x + box_w > (self.size.get("width") or 0) + .01
                or y + box_h > (self.size.get("height") or 0) + .01):
            invalid("Choose a left, top, width and height in points inside slideSize.")
        # Fit the full picture into the selected area without stretching or clipping.
        ratio = min(box_w / width, box_h / height)
        cx, cy = width * ratio, height * ratio
        part = self.slides[slide]
        root = self._part(source, part)
        tree = root.find(PPT + "cSld/" + PPT + "spTree")
        if tree is None:
            invalid("The selected slide has no shape tree.")
        number = max((int(n.get("id")) for n in tree.iter(PPT + "cNvPr") if n.get("id", "").isdigit()), default=0) + 1
        pic = xml.Element(PPT + "pic")
        info = xml.SubElement(pic, PPT + "nvPicPr")
        xml.SubElement(info, PPT + "cNvPr", id=str(number), name=f"Picture {number}", descr=str(operation.get("alt", ""))[:500])
        xml.SubElement(xml.SubElement(info, PPT + "cNvPicPr"), DRAWING + "picLocks", noChangeAspect="1")
        xml.SubElement(info, PPT + "nvPr")
        fill = xml.SubElement(pic, PPT + "blipFill")
        xml.SubElement(fill, DRAWING + "blip", {R + "embed": self._attach(part, data, suffix)})
        xml.SubElement(xml.SubElement(fill, DRAWING + "stretch"), DRAWING + "fillRect")
        shape = xml.SubElement(pic, PPT + "spPr")
        transform = xml.SubElement(shape, DRAWING + "xfrm")
        def emu(points):
            return str(round(points * EMU_PER_POINT))
        xml.SubElement(transform, DRAWING + "off", x=emu(x + (box_w - cx) / 2), y=emu(y + (box_h - cy) / 2))
        xml.SubElement(transform, DRAWING + "ext", cx=emu(cx), cy=emu(cy))
        xml.SubElement(xml.SubElement(shape, DRAWING + "prstGeom", prst="rect"), DRAWING + "avLst")
        tail = tree.find(PPT + "extLst")
        if tail is None:
            tree.append(pic)
        else:
            tail.addprevious(pic)
        self.changes.append("add_image")


    def apply(self, root, operations, track):
        if any(name.lower().startswith("_xmlsignatures/") for name in self.names):
            raise OfficeEditError("office_signed_document", "This Office document is digitally signed. The original has not been changed.")
        if not 1 <= len(operations) <= 50:
            invalid("Send 1 to 50 image changes in a call.")
        seen = set()
        with ZipFile(BytesIO(self.original)) as source:
            self._part(source, "[Content_Types].xml")
            for op in operations:
                if not isinstance(op, dict) or op.get("type") not in PICTURE_OPS:
                    raise OfficeEditError("office_image_batch", "Use a separate call for image changes to this same document.")
                picture = picture_input(root, op.get("image_path"))
                if op["type"] == "add_image":
                    self._add(source, op, picture)
                else:
                    identifier = op.get("image_id")
                    if not isinstance(identifier, str) or identifier in seen:
                        invalid("Select each picture once using the image_id returned by the read tool.")
                    seen.add(identifier)
                    self._replace(op, picture, track)
                if sum(map(len, self.new.values())) > MAX_PACKAGE:
                    invalid("The replacement images exceed the 100 MB document limit.")
            self._discard_unused(source)

    def save(self, target):
        with ZipFile(BytesIO(self.original)) as source, ZipFile(target, "w", ZIP_DEFLATED) as output:
            output.comment = source.comment
            for item in source.infolist():
                name = item.filename
                if name not in self.modified and name not in self.removed:
                    output.writestr(item, source.read(item))
            for name in sorted(self.modified):
                output.writestr(name, xml.tostring(self.parts[name], encoding="UTF-8", xml_declaration=True, standalone=True))
            for name, data in self.new.items():
                output.writestr(name, data)
        if target.stat().st_size > MAX_PACKAGE:
            invalid("The edited document would exceed 100 MB. Choose a smaller image.")
        with ZipFile(target) as check:
            if check.testzip() is not None:
                raise OfficeEditError("office_save_failed", "The edited Office package could not be validated. Nothing was saved.")


def pictures(path, kind):
    try:
        return PicturePackage(path, kind)
    except (KeyError, BadZipFile, xml.XMLSyntaxError, ValueError) as error:
        raise OfficeEditError("office_file_invalid", "The picture relationships are not a readable Office package.") from error
