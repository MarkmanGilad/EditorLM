"""File-route editing for closed PPTX and XLSX documents.

PowerPoint and Excel have no tracked changes in this route. Every edit checks the
value the agent read, and the version-history snapshot taken before edits is the
way back. Workbooks with charts, images, pivots or macros are refused here because
openpyxl would drop those parts; the agent then asks the user to open the workbook
in Excel so the live route can edit it.
"""
from copy import deepcopy
import hashlib
import zipfile

from office_word_ooxml import OfficeEditError, normalize
from office_slide_layout import LAYOUT_OPS, apply_layout, read_geometry

MAX_CELLS = 2000
UNSAFE_XLSX_PARTS = ("xl/drawings/drawing", "xl/charts/", "xl/pivotTables/", "xl/pivotCache/", "xl/media/",
                     "xl/vbaProject.bin", "xl/embeddings/", "xl/ctrlProps/", "xl/slicers/", "xl/timelines/")


# ---------------------------------------------------------------- PowerPoint
def shape_text(shape):
    if not getattr(shape, "has_text_frame", False) or not shape.has_text_frame:
        return None
    return "\n".join(paragraph.text for paragraph in shape.text_frame.paragraphs)


def set_text_frame(text_frame, text):
    """Replace text while keeping the first paragraph's and first run's formatting."""
    from pptx.oxml.ns import qn
    lines = str(text).replace("\r\n", "\n").replace("\r", "\n").split("\n")
    body = text_frame._txBody
    paragraphs = body.findall(qn("a:p"))
    template = deepcopy(paragraphs[0]) if paragraphs else None
    for paragraph in paragraphs:
        body.remove(paragraph)
    for line in lines:
        if template is not None:
            paragraph = deepcopy(template)
            runs = paragraph.findall(qn("a:r"))
            for extra in list(paragraph):
                if extra.tag in (qn("a:r"), qn("a:br"), qn("a:fld")) and (not runs or extra is not runs[0]):
                    paragraph.remove(extra)
            if runs:
                runs[0].find(qn("a:t")).text = line
            else:
                end = paragraph.find(qn("a:endParaRPr"))
                run = paragraph.makeelement(qn("a:r"), {})
                text_element = run.makeelement(qn("a:t"), {})
                text_element.text = line
                run.append(text_element)
                if end is not None:
                    end.addprevious(run)
                else:
                    paragraph.append(run)
        else:
            paragraph = body.makeelement(qn("a:p"), {})
            run = paragraph.makeelement(qn("a:r"), {})
            text_element = run.makeelement(qn("a:t"), {})
            text_element.text = line
            run.append(text_element)
            paragraph.append(run)
        body.append(paragraph)


class PresentationDocument:
    def __init__(self, path):
        from pptx import Presentation
        from io import BytesIO
        contents = path.read_bytes()
        self.version = hashlib.sha256(contents).hexdigest()
        self.prs = Presentation(BytesIO(contents))
        self.changes = []

    def slide(self, identifier):
        for slide in self.prs.slides:
            if slide.slide_id == identifier:
                return slide
        raise OfficeEditError("office_slide_missing", "Slide %s does not exist. Read the presentation again." % identifier)

    def shape(self, slide, identifier):
        for shape in slide.shapes:
            if shape.shape_id == identifier:
                return shape
        raise OfficeEditError("office_shape_missing", "Shape %s does not exist on that slide." % identifier)

    def notes(self, slide):
        if not slide.has_notes_slide:
            return ""
        frame = slide.notes_slide.notes_text_frame
        return frame.text if frame is not None else ""

    def read(self):
        slides = []
        for index, slide in enumerate(self.prs.slides, start=1):
            shapes = []
            for layer, shape in enumerate(slide.shapes, 1):
                item = {"shape": shape.shape_id, "name": shape.name, **read_geometry(shape, layer)}
                if shape.is_placeholder:
                    item["placeholder"] = str(shape.placeholder_format.type).split(".")[-1].split(" ")[0].lower()
                text = shape_text(shape)
                if text is not None:
                    item["text"] = text
                shapes.append(item)
            slides.append({"slide": slide.slide_id, "index": index, "layout": slide.slide_layout.name,
                           "shapes": shapes, "notes": self.notes(slide)})
        layouts = [layout.name for layout in self.prs.slide_layouts]
        return {"slideCount": len(slides), "slides": slides, "layouts": layouts, "version": self.version}

    def expect(self, actual, operation, what):
        if "expected_text" not in operation:
            raise OfficeEditError("office_expected_text_required", "Each operation needs expected_text: the %s text you read." % what)
        if normalize(actual) != normalize(operation["expected_text"]):
            raise OfficeEditError("office_text_changed", "The %s changed since it was read; nothing was overwritten. Read it again." % what)

    def apply(self, operation, _track=False):
        kind = operation.get("type")
        if kind in LAYOUT_OPS:
            apply_layout(self, operation)
        elif kind == "set_text":
            slide = self.slide(operation.get("slide"))
            shape = self.shape(slide, operation.get("shape"))
            current = shape_text(shape)
            if current is None:
                raise OfficeEditError("office_shape_no_text", "That shape cannot hold text.")
            self.expect(current, operation, "shape")
            set_text_frame(shape.text_frame, operation.get("text", ""))
        elif kind == "set_notes":
            slide = self.slide(operation.get("slide"))
            self.expect(self.notes(slide), operation, "notes")
            slide.notes_slide.notes_text_frame.text = str(operation.get("text", ""))
        elif kind == "add_slide":
            self.add_slide(operation)
        elif kind == "delete_slide":
            slide = self.slide(operation.get("slide"))
            title = slide.shapes.title.text_frame.text if slide.shapes.title is not None else ""
            if "expected_title" not in operation:
                raise OfficeEditError("office_expected_text_required", "delete_slide needs expected_title: the slide title you read.")
            self.expect(title, {"expected_text": operation["expected_title"]}, "slide title")
            self.delete_slide(slide)
        else:
            raise OfficeEditError("office_operation_unknown", "Unknown PowerPoint operation '%s'. Comments need the presentation open in PowerPoint on Windows." % kind)
        self.changes.append(kind)

    def add_slide(self, operation):
        name = str(operation.get("layout", "")).strip().lower()
        layout = next((item for item in self.prs.slide_layouts if item.name.lower() == name), None)
        if layout is None:
            raise OfficeEditError("office_layout_missing", "Layout '%s' does not exist. Use a layout name from the read tool." % operation.get("layout"))
        slide = self.prs.slides.add_slide(layout)
        body_text = operation.get("body")
        for shape in slide.placeholders:
            kind = str(shape.placeholder_format.type).split(".")[-1].split(" ")[0].upper()
            if kind in ("TITLE", "CENTER_TITLE") and operation.get("title") is not None:
                set_text_frame(shape.text_frame, operation["title"])
            elif kind in ("BODY", "OBJECT", "SUBTITLE") and body_text is not None:
                set_text_frame(shape.text_frame, body_text)
                body_text = None
        after = operation.get("after_slide")
        identifiers = self.prs.slides._sldIdLst
        new_entry = identifiers[-1]
        if after is not None:
            position = next((i for i, entry in enumerate(identifiers) if int(entry.get("id")) == after), None)
            if position is None:
                raise OfficeEditError("office_slide_missing", "Slide %s does not exist." % after)
            identifiers.remove(new_entry)
            identifiers.insert(position + 1, new_entry)
        return slide.slide_id

    def delete_slide(self, slide):
        identifiers = self.prs.slides._sldIdLst
        for entry in list(identifiers):
            if int(entry.get("id")) == slide.slide_id:
                self.prs.part.drop_rel(entry.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"))
                identifiers.remove(entry)
                return

    def save(self, target):
        self.prs.save(str(target))


# --------------------------------------------------------------------- Excel
def unsafe_workbook_parts(path):
    with zipfile.ZipFile(path) as archive:
        return sorted({name for name in archive.namelist() for prefix in UNSAFE_XLSX_PARTS if name.startswith(prefix)})


def cell_entry(cell):
    value = cell.value
    if isinstance(value, str) and value.startswith("="):
        entry = {"f": value}
    elif value is None:
        entry = {}
    elif hasattr(value, "isoformat"):
        entry = {"v": value.isoformat()}
    else:
        entry = {"v": value}
    return entry


def read_entry(cell):
    entry = dict(cell_entry(cell), a=cell.coordinate)
    if cell.comment is not None:
        entry["note"] = cell.comment.text
    return entry


def comparable(entry):
    if "f" in entry:
        return str(entry["f"])
    value = entry.get("v")
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value)


def expected_comparable(value):
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value)


class WorkbookDocument:
    def __init__(self, path):
        from openpyxl import load_workbook
        self.path = path
        self.unsafe = unsafe_workbook_parts(path)
        self.book = load_workbook(str(path), data_only=False, rich_text=False)
        self.changes = []

    def sheet(self, name):
        if name in (None, ""):
            return self.book.active
        if name not in self.book.sheetnames:
            raise OfficeEditError("office_sheet_missing", "Sheet '%s' does not exist. Sheets: %s" % (name, ", ".join(self.book.sheetnames)))
        return self.book[name]

    def bounds(self, address):
        from openpyxl.utils.cell import range_boundaries
        try:
            first_col, first_row, last_col, last_row = range_boundaries(address)
            if not (1 <= first_row <= last_row <= 1048576 and 1 <= first_col <= last_col <= 16384):
                raise ValueError()
            return first_col, first_row, last_col, last_row
        except (ValueError, TypeError, KeyError):
            raise OfficeEditError("office_range_invalid", "Range '%s' is not a valid A1 range." % address)

    def read(self, sheet_name=None, address=None):
        sheet = self.sheet(sheet_name)
        address = address or sheet.dimensions
        left, top, right, bottom = self.bounds(address)
        count = (bottom - top + 1) * (right - left + 1)
        truncated = count > MAX_CELLS
        # Do not materialize a sparse sheet's entire dimension just to return
        # the first 2,000 cells. A formatted final cell can span billions.
        result_rows, remaining = [], MAX_CELLS
        for index in range(top, bottom + 1):
            if remaining <= 0:
                break
            row = [read_entry(sheet.cell(index, col)) for col in range(left, min(right + 1, left + remaining))]
            result_rows.append(row)
            remaining -= len(row)
        return {"sheets": self.book.sheetnames, "sheet": sheet.title, "range": address,
                "cells": result_rows, "truncated": truncated,
                "names": sorted(self.book.defined_names.keys()) if hasattr(self.book.defined_names, "keys") else [],
                "fileRouteLimitations": self.unsafe}

    def apply(self, operation, _track=False):
        if self.unsafe:
            raise OfficeEditError("office_workbook_complex", "This workbook has charts, images, pivots or macros that the closed-file route would drop. Ask the user to open it in Excel (Windows) so the agent can edit it live.")
        kind = operation.get("type")
        if kind == "set_values":
            sheet = self.sheet(operation.get("sheet"))
            left, top, right, bottom = self.bounds(operation.get("range"))
            values = operation.get("values")
            expected = operation.get("expected")
            def matches(matrix):
                return (isinstance(matrix, list) and len(matrix) == bottom - top + 1
                        and all(isinstance(row, list) and len(row) == right - left + 1 for row in matrix))
            if not matches(values):
                raise OfficeEditError("office_values_shape", "values must be a 2D list with the same shape as the range.")
            if not matches(expected):
                raise OfficeEditError("office_expected_text_required", "expected must be a 2D list of the current values/formulas you read (null for empty cells).")
            rows = list(sheet.iter_rows(min_row=top, max_row=bottom, min_col=left, max_col=right))
            for row, row_expected in zip(rows, expected):
                for cell, value in zip(row, row_expected):
                    if comparable(cell_entry(cell)) != expected_comparable(value):
                        raise OfficeEditError("office_text_changed", "Cell %s changed since it was read; nothing was written. Read the range again." % cell.coordinate)
            mark = operation.get("mark_changes", True)
            for row, row_values in zip(rows, values):
                for cell, value in zip(row, row_values):
                    previous = comparable(cell_entry(cell))
                    cell.value = value
                    if mark and previous != expected_comparable(value) and cell.comment is None:
                        from openpyxl.comments import Comment
                        cell.comment = Comment("EditorLM: previous value: %s" % (previous or "(empty)"), "EditorLM")
        elif kind == "add_sheet":
            name = str(operation.get("name", "")).strip()
            if not name or name in self.book.sheetnames:
                raise OfficeEditError("office_sheet_invalid", "Give a new, unused sheet name.")
            self.book.create_sheet(name)
        elif kind == "add_note":
            sheet = self.sheet(operation.get("sheet"))
            left, top, right, bottom = self.bounds(operation.get("cell"))
            if left != right or top != bottom:
                raise OfficeEditError("office_range_invalid", "Specify one cell for a note.")
            cell = sheet.cell(top, left)
            from openpyxl.comments import Comment
            cell.comment = Comment(str(operation.get("text", "")), "EditorLM")
        else:
            raise OfficeEditError("office_operation_unknown", "Unknown Excel operation '%s'." % kind)
        self.changes.append(kind)

    def save(self, target):
        self.book.save(str(target))
