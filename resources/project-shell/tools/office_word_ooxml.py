"""Edit a closed DOCX as tracked changes by EditorLM, preserving unrelated parts.

The live Word route (office-live-com.ps1) is preferred while Word has the document
open. This module is the file route: the document is not locked, so it is read,
changed in memory and replaced atomically after confirming nobody saved it meanwhile.
Paragraph numbers follow document order of body paragraphs, including table cells,
excluding text boxes, headers and footers — the same order Word's COM model uses.
"""
from copy import deepcopy
from datetime import datetime, timezone
import hashlib

from lxml import etree

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W14_NS = "http://schemas.microsoft.com/office/word/2010/wordml"
XML_NS = "http://www.w3.org/XML/1998/namespace"
AUTHOR = "EditorLM"
INITIALS = "ELM"


def w(name):
    return "{%s}%s" % (W_NS, name)


def xp(element, expression):
    """Namespace-aware XPath that also works on python-docx element classes."""
    return etree._Element.xpath(element, expression, namespaces={"w": W_NS})


class OfficeEditError(Exception):
    """A refused edit. The code is stable and the message is shown to the agent."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


SIMPLE_RUN_CHILDREN = {w("rPr"), w("t"), w("tab"), w("br"), w("cr"), w("noBreakHyphen"), w("softHyphen"),
                       w("lastRenderedPageBreak")}
COMPLEX_RUN_CHILDREN = {w("fldChar"), w("instrText"), w("drawing"), w("object"), w("pict"), w("footnoteReference"),
                        w("endnoteReference"), w("commentReference"), w("sym"), w("ptab")}
DELETED_CONTAINERS = {w("del"), w("moveFrom")}


def normalize(text):
    """Compare what the agent read with what is there now, ignoring line-ending and spacing noise."""
    return " ".join(str(text or "").replace("\r", "\n").replace("\a", "").split())


def nearest(element, tags, stop):
    node = element.getparent()
    while node is not None and node is not stop:
        if node.tag in tags:
            return node
        node = node.getparent()
    return None


def child_text(child):
    if child.tag == w("t"):
        return child.text or ""
    if child.tag == w("tab"):
        return "\t"
    if child.tag in (w("br"), w("cr")):
        return "\n"
    if child.tag == w("noBreakHyphen"):
        return "-"
    return ""


def run_text(run):
    return "".join(child_text(child) for child in run)


class WordDocument:
    def __init__(self, path):
        from docx import Document
        self.path = path
        self.doc = Document(str(path))
        self.body = self.doc.element.body
        self.now = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
        identifiers = [int(v) for v in xp(self.doc.element, "//@w:id") if str(v).lstrip("-").isdigit()]
        self.next_id = max(identifiers + [0]) + 1
        self.changes = []

    # ---- structure -------------------------------------------------------
    def paragraphs(self):
        result = []
        for p in self.body.iter(w("p")):
            if nearest(p, {w("txbxContent")}, self.body) is not None:
                continue
            result.append(p)
        return result

    def live_runs(self, p):
        runs = []
        for r in p.iter(w("r")):
            owner = nearest(r, {w("p")}, None)
            if owner is not p:
                continue
            if nearest(r, DELETED_CONTAINERS, p) is not None:
                continue
            runs.append(r)
        return runs

    def text(self, p):
        return "".join(run_text(r) for r in self.live_runs(p))

    def style_name(self, p):
        style_id = xp(p, "string(w:pPr/w:pStyle/@w:val)")
        if not style_id:
            return "Normal"
        for style in self.doc.styles:
            if style.style_id == style_id:
                return style.name
        return style_id

    def style_id(self, name):
        wanted = str(name or "").strip().lower()
        for style in self.doc.styles:
            if (style.name or "").lower() == wanted or (style.style_id or "").lower() == wanted:
                if style.type is not None and int(style.type) != 1:
                    raise OfficeEditError("office_style_not_paragraph", "Style '%s' is not a paragraph style." % name)
                return style.style_id
        raise OfficeEditError("office_style_missing", "Style '%s' does not exist in this document. Use a style name returned by the read tool." % name)

    def has_revisions(self, p):
        return bool(xp(p, ".//w:ins|.//w:del|.//w:pPrChange|.//w:rPrChange"))

    def heading_level(self, p):
        level = xp(p, "string(w:pPr/w:outlineLvl/@w:val)")
        if level.isdigit() and int(level) < 9:
            return int(level) + 1
        name = self.style_name(p).lower()
        for prefix in ("heading ", "כותרת "):
            if name.startswith(prefix) and name[len(prefix):].strip().isdigit():
                return int(name[len(prefix):].strip())
        return None

    def control_text(self, sdt):
        content = sdt.find(w("sdtContent"))
        if content is None:
            return ""
        return "".join(run_text(r) for r in content.iter(w("r")) if nearest(r, DELETED_CONTAINERS, content) is None)

    def content_controls(self):
        controls = []
        for sdt in self.body.iter(w("sdt")):
            tag = xp(sdt, "string(w:sdtPr/w:tag/@w:val)")
            title = xp(sdt, "string(w:sdtPr/w:alias/@w:val)")
            controls.append({"tag": tag, "title": title, "text": self.control_text(sdt),
                             "placeholder": sdt.find(w("sdtPr") + "/" + w("showingPlcHdr")) is not None})
        return controls

    def read(self, start=1, limit=400):
        paragraphs = self.paragraphs()
        start = max(1, int(start or 1))
        limit = max(1, min(int(limit or 400), 2000))
        items = []
        for index in range(start, min(len(paragraphs), start + limit - 1) + 1):
            p = paragraphs[index - 1]
            item = {"paragraph": index, "text": self.text(p), "style": self.style_name(p)}
            para_id = p.get("{%s}paraId" % W14_NS)
            if para_id:
                item["id"] = para_id
            level = self.heading_level(p)
            if level:
                item["heading"] = level
            if nearest(p, {w("tc")}, self.body) is not None:
                item["inTable"] = True
            if self.has_revisions(p):
                item["trackedChanges"] = True
            items.append(item)
        digest = hashlib.sha256("\n".join(self.text(p) for p in paragraphs).encode("utf-8")).hexdigest()[:16]
        return {"paragraphCount": len(paragraphs), "start": start, "paragraphs": items,
                "contentControls": self.content_controls(),
                "editorlmRevisions": len(self.revision_elements()), "version": digest}

    # ---- primitives ------------------------------------------------------
    def stamp(self, element):
        element.set(w("id"), str(self.next_id))
        self.next_id += 1
        element.set(w("author"), AUTHOR)
        element.set(w("date"), self.now)
        return element

    def run_properties(self, run):
        properties = run.find(w("rPr")) if run is not None else None
        if properties is None:
            return None
        copy = deepcopy(properties)
        for marker in copy.findall(w("rPrChange")) + copy.findall(w("ins")) + copy.findall(w("del")):
            copy.remove(marker)
        for style in copy.findall(w("rStyle")):
            if style.get(w("val")) == "PlaceholderText":
                copy.remove(style)
        return copy if len(copy) else None

    def make_runs(self, text, properties):
        run = etree.Element(w("r"))
        if properties is not None:
            run.append(deepcopy(properties))
        buffer = ""

        def flush():
            nonlocal buffer
            if buffer:
                t = etree.SubElement(run, w("t"))
                t.text = buffer
                t.set("{%s}space" % XML_NS, "preserve")
                buffer = ""
        for character in str(text).replace("\r\n", "\n").replace("\r", "\n"):
            if character == "\n":
                flush()
                etree.SubElement(run, w("br"))
            elif character == "\t":
                flush()
                etree.SubElement(run, w("tab"))
            else:
                buffer += character
        flush()
        return run

    def wrap_insert(self, run, track):
        if not track:
            return run
        wrapper = self.stamp(etree.Element(w("ins")))
        wrapper.append(run)
        return wrapper

    def delete_run(self, run, track):
        if not track:
            run.getparent().remove(run)
            return None
        for t in run.findall(w("t")):
            t.tag = w("delText")
            t.set("{%s}space" % XML_NS, "preserve")
        for instruction in run.findall(w("instrText")):
            instruction.tag = w("delInstrText")
        parent = run.getparent()
        wrapper = self.stamp(etree.Element(w("del")))
        parent.replace(run, wrapper)
        wrapper.append(run)
        return wrapper

    def split_run(self, run, offset):
        """Split one simple run at a live-text offset, returning (left, right)."""
        if any(child.tag not in SIMPLE_RUN_CHILDREN for child in run):
            raise OfficeEditError("office_complex_content", "The text spans a field, image or reference. Edit a smaller span, or ask the user to make this change in Word.")
        right = deepcopy(run)
        position = 0
        left_children = [c for c in run if c.tag != w("rPr")]
        right_children = [c for c in right if c.tag != w("rPr")]
        for left_child, right_child in zip(left_children, right_children):
            text = child_text(left_child)
            end = position + len(text)
            if end <= offset:
                right.remove(right_child)
            elif position >= offset:
                run.remove(left_child)
            else:
                cut = offset - position
                left_child.text = text[:cut]
                right_child.text = text[cut:]
                left_child.set("{%s}space" % XML_NS, "preserve")
                right_child.set("{%s}space" % XML_NS, "preserve")
            position = end
        run.addnext(right)
        return run, right

    def runs_in_span(self, p, start, end):
        """Ensure run boundaries at start/end and return the live runs covering the span."""
        for boundary in (start, end):
            position = 0
            for run in self.live_runs(p):
                length = len(run_text(run))
                if position < boundary < position + length:
                    self.split_run(run, boundary - position)
                    break
                position += length
        selected, position = [], 0
        for run in self.live_runs(p):
            length = len(run_text(run))
            if position >= start and position + length <= end and (length or start < end and start <= position < end):
                selected.append(run)
            position += length
        for run in selected:
            if any(child.tag in COMPLEX_RUN_CHILDREN for child in run):
                raise OfficeEditError("office_complex_content", "The text spans a field, image or reference. Edit a smaller span, or ask the user to make this change in Word.")
        return selected

    def replace_span(self, p, start, end, replacement, track):
        runs = self.runs_in_span(p, start, end)
        properties = self.run_properties(runs[0] if runs else (self.live_runs(p) or [None])[0])
        anchor = None
        for run in runs:
            wrapper = self.delete_run(run, track)
            if wrapper is not None:
                anchor = wrapper
        if replacement:
            inserted = self.wrap_insert(self.make_runs(replacement, properties), track)
            if anchor is not None:
                self.place_after(anchor, inserted)
            else:
                self.insert_at_offset(p, start, inserted)
        return len(runs)

    def place_after(self, node, element):
        """Insert after node without nesting a revision inside another revision."""
        parent = node.getparent()
        if parent is not None and parent.tag in (w("ins"), w("del"), w("moveTo"), w("moveFrom")):
            children = list(parent)
            tail = children[children.index(node) + 1:]
            if tail:
                clone = etree.Element(parent.tag, attrib=dict(parent.attrib))
                clone.set(w("id"), str(self.next_id))
                self.next_id += 1
                for child in tail:
                    clone.append(child)
                parent.addnext(clone)
            parent.addnext(element)
        else:
            node.addnext(element)

    def insert_at_offset(self, p, offset, element):
        position = 0
        for run in self.live_runs(p):
            length = len(run_text(run))
            if position + length >= offset and offset > 0:
                if position + length > offset:
                    run, _ = self.split_run(run, offset - position)
                self.place_after(run, element)
                return
            position += length
        properties = p.find(w("pPr"))
        if properties is not None:
            properties.addnext(element)
        else:
            p.insert(0, element)

    # ---- operations ------------------------------------------------------
    def target(self, operation, snapshot=None):
        paragraphs = snapshot if snapshot is not None else self.paragraphs()
        index = operation.get("paragraph")
        if not isinstance(index, int) or not 1 <= index <= len(paragraphs):
            raise OfficeEditError("office_paragraph_missing", "Paragraph %s does not exist (document has %d). Read the document again." % (index, len(paragraphs)))
        p = paragraphs[index - 1]
        if "expected_text" not in operation:
            raise OfficeEditError("office_expected_text_required", "Each operation needs expected_text: the paragraph text you read.")
        if normalize(self.text(p)) != normalize(operation["expected_text"]):
            raise OfficeEditError("office_text_changed", "Paragraph %d changed since it was read; nothing was overwritten. Read it again and propose the change anew." % index)
        return p

    def find_span(self, p, find):
        text = self.text(p)
        count = text.count(find)
        if count == 0:
            raise OfficeEditError("office_find_missing", "The text to change was not found in that paragraph.")
        if count > 1:
            raise OfficeEditError("office_find_ambiguous", "The text to change appears %d times in that paragraph; give a longer, unique excerpt." % count)
        start = text.index(find)
        return start, start + len(find)

    PARAGRAPH_OPERATIONS = ("replace_text", "insert_paragraph", "delete_paragraph", "apply_style", "add_comment", "add_footnote")

    def apply_all(self, operations, track):
        """Check every operation against the document as read, then apply them all.

        Paragraph numbers refer to the document as it was read, even when an earlier
        operation in the same call inserts or deletes paragraphs.
        """
        snapshot = self.paragraphs()
        resolved = []
        for operation in operations:
            if not isinstance(operation, dict):
                raise OfficeEditError("office_operation_invalid", "Each operation must be an object.")
            kind = operation.get("type")
            if kind == "fill_content_control":
                resolved.append(None)
            elif kind in self.PARAGRAPH_OPERATIONS:
                p = self.target(operation, snapshot)
                if operation.get("find"):
                    self.find_span(p, operation["find"])
                resolved.append(p)
            else:
                raise OfficeEditError("office_operation_unknown", "Unknown Word operation '%s'." % kind)
        for operation, p in zip(operations, resolved):
            self.apply(operation, track, p)

    def apply(self, operation, track, resolved=None):
        kind = operation.get("type")
        if kind in self.PARAGRAPH_OPERATIONS and resolved is None:
            resolved = self.target(operation)
        if kind == "replace_text":
            p = resolved
            text = self.text(p)
            if operation.get("find"):
                start, end = self.find_span(p, operation["find"])
            else:
                start, end = 0, len(text)
            self.replace_span(p, start, end, str(operation.get("text", "")), track)
        elif kind == "insert_paragraph":
            p = resolved
            self.insert_paragraph(p, operation.get("position", "after"), str(operation.get("text", "")), operation.get("style"), track)
        elif kind == "delete_paragraph":
            self.delete_paragraph(resolved, track)
        elif kind == "apply_style":
            self.apply_style(resolved, operation.get("style"), track)
        elif kind == "add_comment":
            p = resolved
            start, end = self.find_span(p, operation["find"]) if operation.get("find") else (0, len(self.text(p)))
            self.add_comment(p, start, end, str(operation.get("comment", "")))
        elif kind == "add_footnote":
            p = resolved
            end = self.find_span(p, operation["find"])[1] if operation.get("find") else len(self.text(p))
            self.add_footnote(p, end, str(operation.get("text", "")), track)
        elif kind == "fill_content_control":
            self.fill_content_control(str(operation.get("tag", "")), str(operation.get("text", "")), track, operation.get("expected_text"))
        else:
            raise OfficeEditError("office_operation_unknown", "Unknown Word operation '%s'." % kind)
        self.changes.append(kind)

    def insert_paragraph(self, anchor, position, text, style, track):
        if position not in ("before", "after"):
            raise OfficeEditError("office_operation_invalid", "position must be before or after.")
        paragraph = etree.Element(w("p"))
        source = anchor.find(w("pPr"))
        properties = deepcopy(source) if source is not None else etree.Element(w("pPr"))
        for child in list(properties):
            if child.tag in (w("sectPr"), w("pPrChange"), w("rPr")):
                properties.remove(child)
        if style:
            for old in properties.findall(w("pStyle")):
                properties.remove(old)
            style_element = etree.Element(w("pStyle"))
            style_element.set(w("val"), self.style_id(style))
            properties.insert(0, style_element)
        if track:
            mark = etree.SubElement(properties, w("rPr"))
            mark.append(self.stamp(etree.Element(w("ins"))))
        if len(properties):
            paragraph.append(properties)
        run_source = None if style else (self.live_runs(anchor) or [None])[0]
        if text:
            paragraph.append(self.wrap_insert(self.make_runs(text, self.run_properties(run_source)), track))
        if position == "after":
            anchor.addnext(paragraph)
        else:
            anchor.addprevious(paragraph)

    def delete_paragraph(self, p, track):
        properties = p.find(w("pPr"))
        if properties is not None and properties.find(w("sectPr")) is not None:
            raise OfficeEditError("office_section_break", "This paragraph ends a section; ask the user to remove it in Word.")
        siblings = [node for node in p.getparent() if node.tag == w("p")]
        if not track:
            if p.getparent().tag == w("tc") and len(siblings) == 1 or p.getparent() is self.body and len(siblings) == 1:
                for run in self.live_runs(p):
                    run.getparent().remove(run)
            else:
                p.getparent().remove(p)
            return
        for run in self.live_runs(p):
            self.delete_run(run, True)
        if properties is None:
            properties = etree.Element(w("pPr"))
            p.insert(0, properties)
        mark = properties.find(w("rPr"))
        if mark is None:
            mark = etree.SubElement(properties, w("rPr"))
        mark.append(self.stamp(etree.Element(w("del"))))

    def apply_style(self, p, style, track):
        if not style:
            raise OfficeEditError("office_operation_invalid", "apply_style needs a style name.")
        identifier = self.style_id(style)
        properties = p.find(w("pPr"))
        if properties is None:
            properties = etree.Element(w("pPr"))
            p.insert(0, properties)
        if track and properties.find(w("pPrChange")) is None:
            previous = deepcopy(properties)
            for child in list(previous):
                if child.tag in (w("rPr"), w("sectPr"), w("pPrChange")):
                    previous.remove(child)
            change = self.stamp(etree.Element(w("pPrChange")))
            change.append(previous)
            properties.append(change)
        for old in properties.findall(w("pStyle")):
            properties.remove(old)
        element = etree.Element(w("pStyle"))
        element.set(w("val"), identifier)
        properties.insert(0, element)

    def add_comment(self, p, start, end, comment):
        if not comment.strip():
            raise OfficeEditError("office_operation_invalid", "add_comment needs comment text.")
        from docx.text.paragraph import Paragraph
        from docx.text.run import Run
        runs = self.runs_in_span(p, start, end) if end > start else []
        if not runs:
            raise OfficeEditError("office_comment_anchor", "There is no text to attach the comment to.")
        paragraph = Paragraph(p, self.doc._body)
        if not hasattr(self.doc, "add_comment"):
            raise OfficeEditError("office_comment_unavailable", "Comments need the EditorLM runtime's python-docx 1.2 or later.")
        self.doc.add_comment([Run(r, paragraph) for r in runs], text=comment, author=AUTHOR, initials=INITIALS)

    def footnotes_root(self):
        for relationship in self.doc.part.rels.values():
            if relationship.reltype.endswith("/footnotes") and not relationship.is_external:
                part = relationship.target_part
                element = getattr(part, "_element", None)
                if element is not None:
                    return part, element, False
                return part, etree.fromstring(part.blob), True
        raise OfficeEditError("office_footnotes_unavailable", "This document has no footnote part yet. Open it in Word and add the first footnote there, or ask the user to.")

    def add_footnote(self, p, offset, text, track):
        if not text.strip():
            raise OfficeEditError("office_operation_invalid", "add_footnote needs text.")
        part, root, raw = self.footnotes_root()
        identifiers = [int(v) for v in xp(root, "//w:footnote/@w:id") if str(v).lstrip("-").isdigit()]
        identifier = max(identifiers + [0]) + 1
        styles = {style.style_id for style in self.doc.styles}
        note = etree.SubElement(root, w("footnote"))
        note.set(w("id"), str(identifier))
        paragraph = etree.SubElement(note, w("p"))
        if "FootnoteText" in styles:
            properties = etree.SubElement(paragraph, w("pPr"))
            etree.SubElement(properties, w("pStyle")).set(w("val"), "FootnoteText")
        reference_run = etree.SubElement(paragraph, w("r"))
        if "FootnoteReference" in styles:
            etree.SubElement(etree.SubElement(reference_run, w("rPr")), w("rStyle")).set(w("val"), "FootnoteReference")
        etree.SubElement(reference_run, w("footnoteRef"))
        paragraph.append(self.make_runs(" " + text, None))
        if raw:
            part._blob = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
        reference = etree.Element(w("r"))
        if "FootnoteReference" in styles:
            etree.SubElement(etree.SubElement(reference, w("rPr")), w("rStyle")).set(w("val"), "FootnoteReference")
        etree.SubElement(reference, w("footnoteReference")).set(w("id"), str(identifier))
        self.insert_at_offset(p, offset, self.wrap_insert(reference, track))

    def fill_content_control(self, tag, text, track, expected_text):
        if not tag:
            raise OfficeEditError("office_operation_invalid", "fill_content_control needs a tag.")
        controls = [sdt for sdt in self.body.iter(w("sdt")) if xp(sdt, "string(w:sdtPr/w:tag/@w:val)") == tag]
        if not controls:
            raise OfficeEditError("office_content_control_missing", "No content control has tag '%s'. Read the document to see the available tags." % tag)
        if not isinstance(expected_text, str):
            raise OfficeEditError("office_expected_text_required", "Repeat the content control text returned by word_read in expected_text.")
        if any(self.control_text(sdt) != expected_text for sdt in controls):
            raise OfficeEditError("office_text_changed", "A matching content control has different text. Read the document again before editing.")
        for sdt in controls:
            properties = sdt.find(w("sdtPr"))
            lock = properties.find(w("lock")) if properties is not None else None
            if lock is not None and lock.get(w("val")) in ("contentLocked", "sdtContentLocked"):
                raise OfficeEditError("office_content_control_locked", "Content control '%s' is locked." % tag)
            content = sdt.find(w("sdtContent"))
            if content is None:
                content = etree.SubElement(sdt, w("sdtContent"))
            placeholder = properties.find(w("showingPlcHdr")) if properties is not None else None
            paragraphs = [p for p in content if p.tag == w("p")]
            nested = content.find(".//" + w("p"))
            if paragraphs:
                container = paragraphs[0]
            elif nested is not None and content.find(w("r")) is None:
                container = nested
            else:
                container = content
            if container is content:
                runs = [r for r in content.iter(w("r")) if nearest(r, DELETED_CONTAINERS, content) is None]
            else:
                runs = self.live_runs(container)
            properties_source = self.run_properties(runs[0] if runs else None)
            if placeholder is not None:
                properties.remove(placeholder)
                for run in runs:
                    run.getparent().remove(run)
                anchor = None
            else:
                anchor = None
                for run in runs:
                    wrapper = self.delete_run(run, track)
                    if wrapper is not None:
                        anchor = wrapper
            inserted = self.wrap_insert(self.make_runs(text, properties_source), track)
            if anchor is not None:
                self.place_after(anchor, inserted)
            elif container is content:
                content.append(inserted)
            else:
                container_properties = container.find(w("pPr"))
                if container_properties is not None:
                    container_properties.addnext(inserted)
                else:
                    container.insert(0, inserted)
            for extra in paragraphs[1:]:
                if placeholder is not None or not track:
                    extra.getparent().remove(extra)
                else:
                    self.delete_paragraph(extra, True)

    # ---- review ------------------------------------------------------------
    def revision_elements(self, paragraphs=None):
        scope = paragraphs if paragraphs is not None else [self.body]
        found = []
        for root in scope:
            for element in root.iter(w("ins"), w("del"), w("pPrChange")):
                if element.get(w("author")) == AUTHOR:
                    found.append(element)
        return found

    def review(self, action, start=None, end=None):
        if action not in ("accept", "reject"):
            raise OfficeEditError("office_operation_invalid", "action must be accept or reject.")
        paragraphs = None
        if start is not None:
            every = self.paragraphs()
            end = end or start
            if not (1 <= start <= end <= len(every)):
                raise OfficeEditError("office_paragraph_missing", "That paragraph range does not exist.")
            paragraphs = every[start - 1:end]
        elements = self.revision_elements(paragraphs)
        removed_paragraphs = []
        for element in elements:
            parent = element.getparent()
            if parent is None:
                continue
            paragraph_mark = parent.tag == w("rPr") and parent.getparent() is not None and parent.getparent().tag == w("pPr")
            if element.tag == w("pPrChange"):
                properties = parent
                if action == "reject":
                    previous = element.find(w("pPr"))
                    for child in list(properties):
                        if child.tag not in (w("rPr"), w("sectPr")):
                            properties.remove(child)
                    for index, child in enumerate(list(previous) if previous is not None else []):
                        properties.insert(index, child)
                else:
                    properties.remove(element)
            elif paragraph_mark:
                p = parent.getparent().getparent()
                inserted = element.tag == w("ins")
                parent.remove(element)
                if (inserted and action == "reject") or (not inserted and action == "accept"):
                    removed_paragraphs.append(p)
            elif element.tag == w("ins") and action == "accept":
                for child in list(element):
                    element.addprevious(child)
                parent.remove(element)
            elif element.tag == w("del") and action == "reject":
                for run in element.iter(w("r")):
                    for t in run.findall(w("delText")):
                        t.tag = w("t")
                    for instruction in run.findall(w("delInstrText")):
                        instruction.tag = w("instrText")
                for child in list(element):
                    element.addprevious(child)
                parent.remove(element)
            else:
                parent.remove(element)
        for p in removed_paragraphs:
            if p.getparent() is not None and not self.text(p).strip():
                siblings = [node for node in p.getparent() if node.tag == w("p")]
                if len(siblings) > 1:
                    p.getparent().remove(p)
        return len(elements)

    def save(self, target):
        self.doc.save(str(target))
