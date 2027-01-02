#!/usr/bin/env python3
"""Read and edit Word, Excel and PowerPoint documents under work/ without making copies.

Routes:
- live: the document is open in its Office application on Windows. Edits go through
  that application (office-live-com.ps1), appear immediately and are never saved here.
- file: the document is closed. It is edited in place, atomically, after checking that
  nobody saved or opened it meanwhile. Word edits are tracked changes by EditorLM.
A document open in Office on another platform is not edited: the user closes it first.

Results are printed as JSON {"ok": true, "result": ...} or {"ok": false, "error": {...}}.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import zipfile

from office_word_ooxml import OfficeEditError, WordDocument
from office_images import PICTURE_OPS, pictures
from office_slide_layout import validate_layout
from office_pptx_xlsx_ooxml import PresentationDocument, WorkbookDocument
from runtime_guard import verify_managed_runtime

KINDS = {".docx": "word", ".xlsx": "excel", ".pptx": "powerpoint"}
APPS = {"word": "Word", "excel": "Excel", "powerpoint": "PowerPoint"}
OPERATION_KIND = {"word_read": "word", "word_edit": "word", "word_revisions": "word", "excel_read": "excel",
                  "excel_edit": "excel", "pptx_read": "powerpoint", "pptx_edit": "powerpoint"}
EDITS = {"word_edit", "word_revisions", "excel_edit", "pptx_edit"}
MAX_BYTES = 100 * 1024 * 1024


def work_document(root, relative, kinds=KINDS):
    value = unicodedata.normalize("NFC", str(relative or "")).replace("\\", "/")
    parts = value.split("/")
    if (not value or value.startswith("/") or len(parts) < 2 or parts[0] != "work"
            or any(part in {"", ".", ".."} or ":" in part or "\0" in part or part.rstrip(". ") != part for part in parts)):
        raise OfficeEditError("office_work_file_required", "Use a DOCX, XLSX or PPTX path inside work/, for example work/brief.docx.")
    suffix = Path(parts[-1]).suffix.lower()
    if suffix not in kinds:
        raise OfficeEditError("office_work_file_required", "Use a DOCX, XLSX or PPTX file inside work/.")
    base = root.resolve()
    current = base
    for part in parts:
        current = current / part
        if current.is_symlink() or getattr(current, "is_junction", lambda: False)():
            raise OfficeEditError("office_work_file_required", "Linked files and folders are not edited.")
    path = current.resolve()
    try:
        path.relative_to((base / "work").resolve())
    except ValueError:
        raise OfficeEditError("office_work_file_required", "Use a file inside work/.")
    return path, kinds[suffix], "/".join(parts)


def lock_file(path):
    """Office keeps a hidden ~$ owner file next to a document while it is open."""
    try:
        entries = os.listdir(path.parent)
    except OSError:
        return None
    name = path.name.lower()
    for entry in entries:
        if not entry.startswith("~$") or len(entry) < 4:
            continue
        rest = entry[2:].lower()
        if rest == name or (name.endswith(rest) and len(name) - len(rest) <= 2 and len(rest) >= 5):
            return path.parent / entry
    return None


def run_com(request):
    script = Path(__file__).with_name("office-live-com.ps1")
    if not script.is_file():
        raise OfficeEditError("office_automation_missing", "The Office automation script is missing. Refresh the EditorLM project tools.")
    system_root = os.environ.get("SystemRoot", r"C:\Windows")
    powershell = Path(system_root) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
    with tempfile.TemporaryDirectory(prefix="editorlm-office-") as directory:
        request_path = Path(directory) / "request.json"
        response_path = Path(directory) / "response.json"
        request_path.write_text(json.dumps(request, ensure_ascii=False), encoding="utf-8")
        try:
            completed = subprocess.run(
                [str(powershell), "-NoProfile", "-NonInteractive", "-Sta", "-ExecutionPolicy", "Bypass", "-File", str(script),
                 "-RequestPath", str(request_path), "-ResponsePath", str(response_path)],
                env={k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"},
                capture_output=True, text=True, timeout=90, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except subprocess.TimeoutExpired:
            if request.get("operation") in EDITS:
                raise OfficeEditError("office_edit_outcome_unknown", "Office stopped responding during the edit. Changes may already be present. Read the open document and its comments before retrying.")
            raise OfficeEditError("office_application_busy", "The Office application did not respond in time. Close any open dialog in it and retry.")
        if not response_path.is_file():
            detail = (completed.stderr or completed.stdout or "").strip()[:400]
            raise OfficeEditError("office_automation_failed", "Office automation did not respond. " + detail)
        return json.loads(response_path.read_text(encoding="utf-8-sig"))


def file_engine(kind, path):
    if path.stat().st_size > MAX_BYTES:
        raise OfficeEditError("office_file_too_large", "Documents over 100 MB are not edited by EditorLM.")
    if not zipfile.is_zipfile(path):
        raise OfficeEditError("office_file_invalid", "The file is not a readable Office document (it may be encrypted).")
    if kind == "word":
        return WordDocument(path)
    if kind == "excel":
        return WorkbookDocument(path)
    return PresentationDocument(path)


def stat_key(path):
    info = path.stat()
    return info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_dev, info.st_ino


def save_in_place(engine, path, before):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".editorlm-", suffix=path.suffix, delete=False) as handle:
        staged = Path(handle.name)
    try:
        engine.save(staged)
        if not zipfile.is_zipfile(staged):
            raise OfficeEditError("office_save_failed", "The edited document could not be written; the original is unchanged.")
        if lock_file(path) is not None:
            raise OfficeEditError("office_opened_meanwhile", "The document was opened in Office during the edit; nothing was saved. Retry: the edit will go through the open document.")
        version = getattr(engine, "version", None)
        if stat_key(path) != before or (version and hashlib.sha256(path.read_bytes()).hexdigest() != version):
            raise OfficeEditError("office_file_changed", "The document was saved by someone else during the edit; nothing was overwritten. Read it again.")
        shutil.copymode(path, staged)
        os.replace(staged, path)
    finally:
        if staged.exists():
            staged.unlink()


def picture_edit(request):
    items = request.get("operations")
    return isinstance(items, list) and any(isinstance(item, dict) and item.get("type") in PICTURE_OPS for item in items)


def file_route(operation, kind, path, request, root):
    before = stat_key(path)
    if operation.endswith("_edit") and picture_edit(request):
        engine = pictures(path, kind)
        tracked = kind == "word" and request.get("track_changes", True) is not False
        engine.apply(root, request["operations"], tracked)
        if engine.changes:
            save_in_place(engine, path, before)
        return {"applied": engine.changes, "saved": bool(engine.changes), "trackChanges": tracked, "route": "file"}
    if operation.endswith("_read"):
        inventory = pictures(path, kind).inventory()
        if request.get("images_only") is True:
            return dict(inventory, route="file")
    engine = file_engine(kind, path)
    if operation == "pptx_edit" and "expected_version" in request and engine.version != request["expected_version"]:
        raise OfficeEditError("office_layout_changed", "The presentation has changed. Read it again before editing the same file.")
    if operation == "word_read":
        return dict(engine.read(request.get("start"), request.get("limit")), route="file", **inventory)
    if operation == "excel_read":
        return dict(engine.read(request.get("sheet"), request.get("range")), route="file", **inventory)
    if operation == "pptx_read":
        return dict(engine.read(), route="file", **inventory)
    if operation == "word_revisions":
        count = engine.review(request.get("action"), request.get("from_paragraph"), request.get("to_paragraph"))
        if count:
            save_in_place(engine, path, before)
        return {"action": request.get("action"), "revisions": count, "saved": bool(count), "route": "file"}
    operations = request.get("operations")
    if not isinstance(operations, list) or not operations:
        raise OfficeEditError("office_operation_invalid", "operations must list at least one change.")
    track = request.get("track_changes", True) is not False
    if kind == "word":
        engine.apply_all(operations, track)
    else:
        for item in operations:
            if not isinstance(item, dict):
                raise OfficeEditError("office_operation_invalid", "Each operation must be an object.")
            engine.apply(item)
    save_in_place(engine, path, before)
    result = {"applied": engine.changes, "saved": True, "route": "file"}
    if kind == "word":
        result["trackChanges"] = track
    return result


def handle(root, request):
    operation = request.get("operation")
    if operation == "create_document":
        return create_document(root, request)
    if operation != "status" and operation not in OPERATION_KIND:
        raise OfficeEditError("office_operation_unknown", "Unknown Office operation '%s'." % operation)
    path, kind, relative = work_document(root, request.get("path"))
    if operation != "status" and OPERATION_KIND[operation] != kind:
        raise OfficeEditError("office_wrong_tool", "%s is a %s document; use the %s tools." % (relative, APPS[kind], APPS[kind]))
    if not path.is_file():
        raise OfficeEditError("office_file_missing", "%s does not exist." % relative)
    if operation == "pptx_edit":
        validate_layout(request)
    lock = lock_file(path)
    note = None
    if lock is not None and (picture_edit(request) or request.get("images_only") is True):
        raise OfficeEditError("office_image_open", "Save and close the document in %s, then read images_only and retry the same file. Its EditorLM preview can stay open. Do not make a copy." % APPS[kind])
    if lock is not None and sys.platform == "win32":
        live = run_com(dict(request, path=str(path), kind=kind))
        if not live.get("ok"):
            return live
        result = live.get("result") or {}
        if result.get("open") is not False:
            return {"ok": True, "result": dict(result, path=relative, application=APPS[kind])}
        if operation in EDITS:
            raise OfficeEditError("office_document_unreachable", "%s reports the file as open, but EditorLM cannot reach it (another window, user or computer). Ask the user to close it there, then retry." % APPS[kind])
        note = "%s reports the file as open elsewhere; unsaved changes there are not included." % APPS[kind]
    elif lock is not None:
        if operation in EDITS:
            raise OfficeEditError("office_open_elsewhere", "%s is open in %s. Live editing of open documents is available on Windows; here, ask the user to save and close it in %s, then retry." % (relative, APPS[kind], APPS[kind]))
        note = "The document is open in %s; unsaved changes there are not included." % APPS[kind]
    if operation == "status":
        result = {"open": lock is not None and note is not None, "route": "file", "liveEditing": False}
    else:
        result = file_route(operation, kind, path, request, root)
    result.update(path=relative, application=APPS[kind])
    if note:
        result["note"] = note
    return {"ok": True, "result": result}


# ------------------------------------------------------------ new documents
CONTENT_TYPES = {
    "word": (b"application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml",
             b"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"),
    "excel": (b"application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml",
              b"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"),
    "powerpoint": (b"application/vnd.openxmlformats-officedocument.presentationml.template.main+xml",
                   b"application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"),
}
TEMPLATE_SUFFIXES = {"word": {".dotx", ".docx"}, "excel": {".xltx", ".xlsx"}, "powerpoint": {".potx", ".pptx"}}
CUSTOM_PROPERTIES = "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"
CUSTOM_RELATIONSHIP = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties"
VT = "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"


def with_template_property(data_by_name, label):
    """Record the template's display name (never its local path) as a custom document property."""
    from lxml import etree
    from xml.sax.saxutils import escape
    name = "docProps/custom.xml"
    if name in data_by_name:
        root = etree.fromstring(data_by_name[name])
        for existing in root.findall("{%s}property" % CUSTOM_PROPERTIES):
            if existing.get("name") == "EditorLMTemplate":
                root.remove(existing)
        identifiers = [int(p.get("pid")) for p in root if str(p.get("pid", "")).isdigit()]
        prop = etree.SubElement(root, "{%s}property" % CUSTOM_PROPERTIES, fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}", pid=str(max(identifiers + [1]) + 1), name="EditorLMTemplate")
        etree.SubElement(prop, "{%s}lpwstr" % VT).text = label
        data_by_name[name] = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
        return
    data_by_name[name] = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="%s" xmlns:vt="%s">'
                          '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="EditorLMTemplate"><vt:lpwstr>%s</vt:lpwstr></property></Properties>'
                          % (CUSTOM_PROPERTIES, VT, escape(label))).encode("utf-8")
    rels = etree.fromstring(data_by_name["_rels/.rels"])
    ids = {r.get("Id") for r in rels}
    identifier = next("rId%d" % n for n in range(100, 10000) if "rId%d" % n not in ids)
    etree.SubElement(rels, "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship", Id=identifier, Type=CUSTOM_RELATIONSHIP, Target="docProps/custom.xml")
    data_by_name["_rels/.rels"] = etree.tostring(rels, xml_declaration=True, encoding="UTF-8", standalone=True)
    types = etree.fromstring(data_by_name["[Content_Types].xml"])
    etree.SubElement(types, "{http://schemas.openxmlformats.org/package/2006/content-types}Override", PartName="/docProps/custom.xml",
                     ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml")
    data_by_name["[Content_Types].xml"] = etree.tostring(types, xml_declaration=True, encoding="UTF-8", standalone=True)


def without_attached_template(data_by_name):
    """A created document should not depend on the template file's location."""
    from lxml import etree
    settings = "word/settings.xml"
    if settings in data_by_name:
        root = etree.fromstring(data_by_name[settings])
        for element in root.findall("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}attachedTemplate"):
            root.remove(element)
        data_by_name[settings] = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    rels = "word/_rels/settings.xml.rels"
    if rels in data_by_name:
        root = etree.fromstring(data_by_name[rels])
        for relationship in list(root):
            if relationship.get("Type", "").endswith("/attachedTemplate"):
                root.remove(relationship)
        data_by_name[rels] = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


def blank_presentation_language(presentation, proofing, rtl):
    """Set defaults for slides added later, only in the library's empty presentation."""
    from pptx.oxml.ns import qn
    presentation.core_properties.language = proofing
    paragraphs = {qn("a:pPr"), qn("a:defPPr"), *(qn(f"a:lvl{i}pPr") for i in range(1, 10))}
    runs = {qn("a:defRPr"), qn("a:rPr"), qn("a:endParaRPr")}
    parts = [presentation]
    for master in presentation.slide_masters:
        parts.extend([master, *master.slide_layouts])
    for part in parts:
        for element in part._element.iter():
            if element.tag in runs:
                element.set("lang", proofing)
            elif rtl and element.tag in paragraphs:
                element.set("rtl", "1")
                if element.get("algn") == "l":
                    element.set("algn", "r")
                if "marL" in element.attrib and "marR" not in element.attrib:
                    element.set("marR", element.attrib.pop("marL"))


def blank_document(kind, language, staged):
    # These are Office proofing tags for an explicitly chosen document language.
    # No user template, existing document, host preference or OCR hint is changed.
    proofing = {"en": "en-US", "fr": "fr-FR", "es": "es-ES", "ar": "ar-SA", "he": "he-IL"}.get(str(language))
    rtl = language in ("he", "ar")
    if kind == "word":
        from docx import Document
        document = Document()
        if proofing:
            from docx.oxml.ns import qn
            from docx.oxml import OxmlElement
            document.core_properties.language = proofing
            normal = document.styles["Normal"].element
            if rtl:
                normal.get_or_add_pPr().append(OxmlElement("w:bidi"))
                table = document.styles["Normal Table"].element.find(qn("w:tblPr"))
                if table is not None:
                    table.insert(0, OxmlElement("w:bidiVisual"))
            # Do not force every text run to RTL. Latin fragments keep their own direction.
            lang = OxmlElement("w:lang")
            lang.set(qn("w:bidi" if rtl else "w:val"), proofing)
            normal.get_or_add_rPr().append(lang)
        document.save(str(staged))
    elif kind == "excel":
        from openpyxl import Workbook
        book = Workbook()
        if proofing:
            book.properties.language = proofing
            book.active.sheet_view.rightToLeft = rtl
            book.active.title = {"he": "גיליון1", "ar": "ورقة1", "fr": "Feuil1", "es": "Hoja1"}.get(language, book.active.title)
        book.save(str(staged))
    else:
        from pptx import Presentation
        from pptx.util import Emu
        presentation = Presentation()
        presentation.slide_width = Emu(12192000)
        presentation.slide_height = Emu(6858000)
        if proofing:
            blank_presentation_language(presentation, proofing, rtl)
        presentation.save(str(staged))


def create_document(root, request):
    kind = request.get("kind")
    if kind not in CONTENT_TYPES:
        raise OfficeEditError("office_operation_invalid", "kind must be word, excel or powerpoint.")
    suffix = {"word": ".docx", "excel": ".xlsx", "powerpoint": ".pptx"}[kind]
    output, output_kind, relative = work_document(root, request.get("output"), {suffix: kind})
    if output.exists() or lock_file(output) is not None:
        raise OfficeEditError("office_file_exists", "%s already exists; choose another name." % relative)
    template = request.get("template")
    label = str(request.get("template_label") or "")
    with tempfile.TemporaryDirectory(prefix="editorlm-new-") as directory:
        staged = Path(directory) / ("new" + suffix)
        if not template:
            blank_document(kind, request.get("language"), staged)
            label = label or "blank"
        else:
            source = Path(template)
            if not source.is_absolute():
                source = root / template
            source = source.resolve()
            if source.suffix.lower() not in TEMPLATE_SUFFIXES[kind] or not source.is_file() or not zipfile.is_zipfile(source):
                raise OfficeEditError("office_template_invalid", "The template is not a readable %s template." % APPS[kind])
            data_by_name, entries = {}, []
            with zipfile.ZipFile(source) as archive:
                for entry in archive.infolist():
                    entries.append(entry)
                    data_by_name[entry.filename] = archive.read(entry)
            template_type, document_type = CONTENT_TYPES[kind]
            data_by_name["[Content_Types].xml"] = data_by_name["[Content_Types].xml"].replace(template_type, document_type)
            if kind == "word":
                without_attached_template(data_by_name)
            with_template_property(data_by_name, label or source.stem)
            with zipfile.ZipFile(staged, "w", zipfile.ZIP_DEFLATED) as archive:
                written = set()
                for entry in entries:
                    archive.writestr(entry, data_by_name[entry.filename])
                    written.add(entry.filename)
                for name in sorted(set(data_by_name) - written):
                    archive.writestr(name, data_by_name[name])
        file_engine(kind, staged)  # The created file must open with the same engines the agent uses.
        output.parent.mkdir(parents=True, exist_ok=True)
        with output.open("xb") as target, staged.open("rb") as prepared:
            shutil.copyfileobj(prepared, target)
    return {"ok": True, "result": {"path": relative, "application": APPS[kind], "template": label}}


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except AttributeError:
        pass
    parser = argparse.ArgumentParser(description="Read and edit Office documents under work/ in place.")
    parser.add_argument("--project-root", default=".")
    parser.add_argument("--request-file", required=True)
    args = parser.parse_args()
    verify_managed_runtime()
    root = Path(args.project_root).resolve()
    request = json.loads(Path(args.request_file).read_text(encoding="utf-8"))
    try:
        response = handle(root, request)
    except OfficeEditError as error:
        response = {"ok": False, "error": {"code": error.code, "message": error.message}}
    print(json.dumps(response, ensure_ascii=False, default=str))


if __name__ == "__main__":
    main()
