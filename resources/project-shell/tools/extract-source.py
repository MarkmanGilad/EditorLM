#!/usr/bin/env python
"""EditorLM local extractor for one approved source."""

from registry_state import save_registry_state, file_fingerprint, read_registry_file
import argparse
import csv
import hashlib
import io
import json
import os
import re
import sys
import uuid
import warnings
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from project_layout import artifact_id, ensure_managed_directory, existing_project_path, local_io_root, publish_immutable, require_evidence_source
from runtime_guard import verify_managed_runtime

verify_managed_runtime()


SUPPORTED = {
    ".html": "html", ".htm": "html", ".eml": "email", ".rtf": "rtf", ".csv": "csv", ".xlsx": "excel", ".xls": "excel",
    ".pdf": "pdf", ".docx": "docx", ".pptx": "pptx", ".ipynb": "notebook",
}


def utc_now():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def clean(value):
    return re.sub(r"\s+", " ", str(value)).strip()


def console_safe(value):
    """Return text that can be printed even in a legacy Windows console."""
    encoding = sys.stdout.encoding or "utf-8"
    return str(value).encode(encoding, errors="backslashreplace").decode(encoding)


def source_path(project_root, value):
    relative_path = require_evidence_source(project_root, value)
    path = PurePosixPath(relative_path)
    if path.suffix.lower() not in SUPPORTED:
        raise ValueError("This source format has no local extractor.")
    return path.as_posix()


def append_block(lines, entries, location, kind, text):
    text = text.strip()
    if not text:
        return
    if lines:
        lines.append("")
    start = len(lines) + 1
    lines.extend(text.splitlines())
    entries.append({
        "sourceLocation": location,
        "kind": kind,
        "parsedTextLineStart": start,
        "parsedTextLineEnd": len(lines),
    })


def extract_rtf(path, metadata=None):
    """Retain text destinations with logical/byte provenance; never execute fields.

    This is a text reader, not a layout engine. Unknown destinations, objects and
    font-dependent interpretation still require explicit source coverage review.
    """
    if path.stat().st_size > 64 * 1024 * 1024:
        raise ValueError("RTF exceeds the 64 MiB local extraction limit.")
    raw = path.read_bytes().decode("latin-1")  # One character per original byte.
    if not raw.startswith(r"{\rtf"):
        raise ValueError("Invalid RTF document header.")
    visible = {"footnote", "annotation", "header", "headerl", "headerr", "headerf",
               "footer", "footerl", "footerr", "footerf", "fldrslt", "shptxt"}
    ignored = {"fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "objdata",
               "fldinst", "datastore", "themedata", "listtable", "listoverridetable",
               "revtbl", "rsidtbl", "generator", "xmlnstbl", "filetbl"}
    state = dict(skip=False, parent_skip=False, uc=1, codepage="cp1252", context="body",
                 starred=False, start=0, image_index=None)
    stack, lines, entries, parts, byte_run = [], [], [], [], bytearray()
    inventory, occurrences, images = [], {}, []
    image_count = 0
    index, fallback, segment_start, segment_end, paragraph = 0, 0, 0, 0, 0

    def decode_bytes():
        if byte_run:
            try:
                parts.append(bytes(byte_run).decode(state["codepage"], errors="strict"))
            except (LookupError, UnicodeDecodeError) as error:
                raise ValueError("RTF text cannot be decoded using its declared code page.") from error
            byte_run.clear()

    def flush():
        nonlocal paragraph
        decode_bytes()
        # RTF Unicode controls contain UTF-16 code units, including surrogate pairs.
        try:
            text = "".join(parts).encode("utf-16-le", "surrogatepass").decode("utf-16-le")
        except UnicodeDecodeError as error:
            raise ValueError("RTF contains an unpaired Unicode surrogate.") from error
        parts.clear()
        text = clean(text)
        if text:
            paragraph += 1
            location = f"paragraph[{paragraph}]"
            if state["context"] != "body":
                location = state["context"] + "/" + location
            append_block(lines, entries, location, "rtf-text", text)
            entries[-1].update(rtfDestination=state["context"], sourceByteStart=segment_start,
                               sourceByteEnd=segment_end, locationBasis="RTF logical text occurrence; original byte range, not a rendered page")

    def emit(value, position, end, as_byte=False):
        nonlocal segment_start, segment_end, fallback
        if fallback:
            fallback -= 1
            return
        if state["skip"]:
            return
        if not parts and not byte_run:
            segment_start = position
        segment_end = end
        if as_byte:
            byte_run.append(value)
        else:
            decode_bytes()
            parts.append(value)

    while index < len(raw):
        position = index
        char = raw[index]
        index += 1
        if char == "{":
            decode_bytes()
            if len(stack) >= 512:
                raise ValueError("RTF nesting exceeds the local parser limit.")
            stack.append(state)
            state = {**state, "parent_skip": state["skip"], "starred": False, "start": position, "image_index": None}
            fallback = 0
            continue
        if char == "}":
            if not stack:
                raise ValueError("Unbalanced RTF closing group.")
            if state["image_index"] is not None:
                images[state["image_index"]]["sourceByteEnd"] = index
            parent = stack.pop()
            if parent["context"] != state["context"] or parent["skip"] != state["skip"]:
                flush()
            else:
                decode_bytes()
            state = parent
            fallback = 0
            if not stack and raw[index:].strip():
                raise ValueError("Unexpected content after the RTF root group.")
            continue
        if char in "\r\n":
            continue  # Source wrapping is not a document paragraph.
        if char != "\\":
            emit(ord(char), position, index, True)
            continue
        if index >= len(raw):
            raise ValueError("Incomplete RTF escape.")
        control = raw[index]
        index += 1
        if control in "\\{}":
            emit(control, position, index)
            continue
        if control == "'":
            token = raw[index:index + 2]
            if not re.fullmatch(r"[0-9a-fA-F]{2}", token):
                raise ValueError("Invalid RTF hexadecimal escape.")
            index += 2
            emit(int(token, 16), position, index, True)
            continue
        if control in "~_-":
            emit({"~": "\u00a0", "_": "\u2011", "-": "\u00ad"}[control], position, index)
            continue
        if control == "*":
            state["starred"] = True
            continue
        match = re.match(r"([A-Za-z]+)(-?\d+)? ?", raw[index - 1:])
        if not match:
            continue
        word, number = match.group(1), match.group(2)
        index = index - 1 + len(match.group(0))
        if word == "bin":
            if number is None or int(number) < 0 or index + int(number) > len(raw):
                raise ValueError("Invalid RTF binary payload length.")
            inventory.append(dict(destination="binary", sourceByteStart=position, sourceByteEnd=index + int(number)))
            index += int(number)
            continue
        if word == "pict":
            # Record even ignored shape/fallback containers, without decoding payloads.
            flush()
            state["skip"] = True
            state["starred"] = False
            image_count += 1
            inventory.append(dict(destination="pict", sourceByteStart=state["start"], reason="image occurrence"))
            if len(images) < 900:
                state["image_index"] = len(images)
                images.append(dict(sourceByteStart=state["start"], sourceLocation=f"image[{image_count}]/byte[{state['start']}]"))
            continue
        if word in visible or word in ignored or state["starred"]:
            starred = state["starred"]
            state["starred"] = False
            if not state["parent_skip"]:
                flush()
                occurrences[word] = occurrences.get(word, 0) + 1
                if word in visible:
                    state["context"] = f"{word}[{occurrences[word]}]"
                    state["skip"] = False
                else:
                    state["skip"] = True
                    inventory.append(dict(destination=word, sourceByteStart=state["start"],
                                          reason="uninterpreted destination" if starred and word not in ignored else "non-body destination"))
            continue
        if word in {"par", "line", "row", "page", "sect"}:
            if not state["skip"]:
                flush()
        elif word in {"tab", "cell"}:
            emit("\t", position, index)
        elif word == "ansicpg" and number:
            decode_bytes()
            codepage = "cp" + number
            try:
                "".encode(codepage)
            except LookupError as error:
                raise ValueError("Unsupported RTF code page: " + number) from error
            state["codepage"] = codepage
        elif word == "uc" and number is not None:
            if not 0 <= int(number) <= 16:
                raise ValueError("Invalid RTF Unicode fallback length.")
            state["uc"] = int(number)
        elif word == "u" and number is not None:
            value = int(number)
            if not -32768 <= value <= 65535:
                raise ValueError("Invalid RTF Unicode code unit.")
            fallback = 0
            emit(chr(value & 65535), position, index)
            fallback = state["uc"]
        elif word in {"emdash", "endash", "bullet", "lquote", "rquote", "ldblquote", "rdblquote"}:
            emit({"emdash": "—", "endash": "–", "bullet": "•", "lquote": "‘", "rquote": "’",
                  "ldblquote": "“", "rdblquote": "”"}[word], position, index)
    if stack:
        raise ValueError("Unbalanced RTF group.")
    flush()
    if not lines and not images:
        raise ValueError("No readable text or image occurrence was extracted from this RTF source.")
    if metadata is not None:
        source_sha = hashlib.sha256(raw.encode("latin-1")).hexdigest()
        for image in images:
            image.update(id="rtf-image-" + hashlib.sha256(f"{source_sha}:{image['sourceByteStart']}:{image['sourceByteEnd']}".encode()).hexdigest(),
                         domain="objects", visualKind="linked-image", completionRequired=True, status="pending", presence="present", scanned=True,
                         capabilities=["detect"], note="RTF image occurrence requires review at its original byte location; payload was not opened.")
        if image_count > len(images):
            images.append(dict(id="rtf-image-inventory-limit", domain="objects", visualKind="linked-image", completionRequired=True,
                               status="unresolved", presence="present", scanned=True, capabilities=["detect"],
                               note="Additional RTF images exceed the bounded inventory; keep unlisted occurrences unresolved."))
        metadata["rtfInventory"] = {"version": 4, "destinations": inventory, "images": images, "imageCount": image_count,
                                    "textDestinations": occurrences,
                                    "limitation": "Logical text extraction only; inspect font-specific encodings, unsupported destinations, objects and layout."}
    return ("\n".join(lines) + "\n" if lines else ""), entries


MAX_CSV_BYTES = 64 * 1024 * 1024


def extract_csv(path):
    if path.stat().st_size > MAX_CSV_BYTES:
        raise ValueError("CSV exceeds the 64 MiB local extraction limit; provide an approved smaller source.")
    raw = path.read_bytes()
    if len(raw) > MAX_CSV_BYTES:
        raise ValueError("CSV exceeds the local extraction limit.")
    # A BOM is authoritative. Never guess a legacy code page: Latin-1 silently
    # turns Hebrew/Windows encodings into different but apparently valid text.
    encoding = "utf-8-sig"
    if raw.startswith((b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")):
        encoding = "utf-32"
    elif raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        encoding = "utf-16"
    try:
        decoded = raw.decode(encoding)
    except UnicodeDecodeError as error:
        raise ValueError("CSV encoding is not unambiguous UTF-8 or BOM-marked Unicode; provide a UTF-8 copy without changing the original.") from error
    if "\x00" in decoded:
        raise ValueError("CSV contains NUL characters; verify its encoding before extraction.")
    dialect = csv.excel
    try:
        dialect = csv.Sniffer().sniff(decoded[:65536], delimiters=",;\t|")
    except csv.Error:
        pass
    lines, entries = [], []
    try:
        for row_number, row in enumerate(csv.reader(io.StringIO(decoded, newline=""), dialect, strict=True), start=1):
            # Retain textual numbers and embedded line boundaries, not inferred values.
            values = [value.replace("\r\n", "\n").replace("\r", "\n") for value in row]
            append_block(lines, entries, f"row[{row_number}]", "csv-row", " | ".join(values))
    except csv.Error as error:
        raise ValueError(f"CSV record is malformed or exceeds the parser field limit: {error}") from error
    return "\n".join(lines) + "\n", entries


def excel_value(value):
    return "" if value is None else clean(value)


def column_name(index):
    value = ""
    while index:
        index, remainder = divmod(index - 1, 26)
        value = chr(65 + remainder) + value
    return value


def extract_xlsx(path, metadata=None, asset_files=None):
    # Visual publication is enabled only by the caller supplying metadata;
    # ordinary extraction keeps its existing contract until integration lands.
    inventory = None
    if metadata is not None:
        from xlsx_source import inventory_xlsx
        from xlsx_inventory_contract import valid_xlsx_inventory
        inventory = inventory_xlsx(path)
        if not valid_xlsx_inventory(inventory, inventory['sourceSha256']):
            raise ValueError('Invalid XLSX visual inventory')
    from openpyxl import load_workbook
    workbook = load_workbook(path, read_only=True, data_only=False)
    lines, entries = [], []
    for worksheet in workbook.worksheets:
        # Read actual worksheet XML, not a potentially stale producer dimension.
        worksheet.reset_dimensions()
        append_block(lines, entries, f"sheet[{worksheet.title}]", "worksheet", f"## Sheet: {worksheet.title}")
        for row_number, row in enumerate(worksheet.iter_rows(values_only=False), start=1):
            values = [("Formula expression: " + excel_value(cell.value) + " [cached result not extracted]")
                      if cell.data_type == "f" else excel_value(cell.value) for cell in row]
            append_block(lines, entries, f"{worksheet.title}!{column_name(1)}{row_number}", "worksheet-row", " | ".join(values))
            for column_number, value in enumerate(values, start=1):
                if value:
                    entries.append({
                        "sourceLocation": f"{worksheet.title}!{column_name(column_number)}{row_number}",
                        "kind": "cell",
                        "parsedTextLineStart": len(lines),
                        "parsedTextLineEnd": len(lines),
                    })
    workbook.close()
    if inventory is not None:
        from visual_source_contract import VisualAssets
        import zipfile
        assets = VisualAssets()
        with zipfile.ZipFile(path) as package:
            for visual in inventory['visuals']:
                location = {key: visual[key] for key in ('sourcePart', 'drawingPart', 'drawingRelationshipId',
                    'structuralPath', 'elementId', 'sheetIndex', 'sheetName', 'sheetState', 'cell', 'sourceLocation', 'locationStatus')}
                location.update(unitKind='xlsx-element', contextSha256=visual['candidateSha256'])
                marker = None
                if visual['kind'] == 'image' and len(visual['images']) == 1:
                    part = visual['images'][0]; data = package.read(part)
                    if hashlib.sha256(data).hexdigest() != visual['dependencies'][part]:
                        raise ValueError('XLSX media changed during extraction')
                    mime = 'image/png' if data.startswith(b'\x89PNG\r\n\x1a\n') else 'image/jpeg' if data.startswith(b'\xff\xd8\xff') else None
                    if mime:
                        marker = assets.add(data, mime, {**location,
                            'viewingBasis': 'Original embedded image; crop, transform, anchor and sheet context still require review.'})
                if marker is None:
                    marker = assets.candidate(json.dumps({'candidateSha256': visual['candidateSha256'],
                        'dependencies': visual['dependencies']}, sort_keys=True).encode(), location,
                        'XLSX visual occurrence requires verified viewing; stored labels do not establish visual meaning.')
                append_block(lines, entries, visual['sourceLocation'], 'visual-marker', marker)
                entries[-1].update(location)
                for index, label in enumerate(visual['labels'], 1):
                    start = len(entries)
                    append_block(lines, entries, visual['sourceLocation'] + '/label[' + str(index) + ']', 'stored-visual-label', label['text'])
                    if len(entries) > start:
                        entries[-1].update(label, elementId=visual['elementId'] + '/label[' + str(index) + ']',
                                          unitKind='xlsx-label', sheetIndex=visual['sheetIndex'], sheetName=visual['sheetName'])
        if file_fingerprint(path) != inventory['sourceSha256']:
            raise ValueError('XLSX changed during extraction')
        metadata.update(schemaVersion=7, xlsxInventory=inventory, sourceSha256=inventory['sourceSha256'],
                        visualAssets=list(assets.records.values()))
        if asset_files is not None: asset_files.update(assets.files)
    return "\n".join(lines) + "\n", entries


def extract_xls(path):
    import xlrd
    workbook = xlrd.open_workbook(path)
    lines, entries = [], []
    for worksheet in workbook.sheets():
        append_block(lines, entries, f"sheet[{worksheet.name}]", "worksheet", f"## Sheet: {worksheet.name}")
        for row_index in range(worksheet.nrows):
            values = [excel_value(worksheet.cell_value(row_index, column)) for column in range(worksheet.ncols)]
            row_number = row_index + 1
            append_block(lines, entries, f"{worksheet.name}!{column_name(1)}{row_number}", "worksheet-row", " | ".join(values))
            for column_number, value in enumerate(values, start=1):
                if value:
                    entries.append({
                        "sourceLocation": f"{worksheet.name}!{column_name(column_number)}{row_number}",
                        "kind": "cell",
                        "parsedTextLineStart": len(lines),
                        "parsedTextLineEnd": len(lines),
                    })
    return "\n".join(lines) + "\n", entries


def extract_pdf(path, metadata=None, previous_inventory=None):
    from pdf_reader import read_pdf
    from pdf_inventory import bounded_inventory_pdf
    reader, read_diagnostics = read_pdf(path)
    if metadata is not None:
        metadata["pageCount"] = len(reader.pages)
        metadata["pdfReadDiagnostics"] = read_diagnostics
    lines, entries = [], []
    from pdf_text import PdfTextExtractor
    with PdfTextExtractor(reader) as extractor:
        for page_number in range(1, len(reader.pages) + 1):
            text, method = extractor.page(page_number)
            if not clean(text):
                continue
            append_block(lines, entries, f"page[{page_number}]", "pdf-page", clean(text))
            # The direct route flattens a page to one line.
            if method.get('warnings'):
                method['warnings'] = [{'line': 1, 'reason': reason}
                                      for reason in sorted({w['reason'] for w in method['warnings']})]
            entries[-1]['pdfTextExtraction'] = method
    if metadata is not None:
        metadata['pdfInventory'] = bounded_inventory_pdf(path, previous=previous_inventory)
    if not lines:
        raise ValueError("No selectable text was extracted from this PDF. It may require the later OCR or image-vision workflow.")
    return "\n".join(lines) + "\n", entries


def extract_docx(path, metadata=None, asset_files=None):
    from docx import Document
    from docx_source import inventory_docx
    inventory = inventory_docx(path)
    styles = {style.style_id: style.name for style in Document(path).styles}
    lines, entries = [], []
    for item in inventory['paragraphs']:
        text = item['text']
        match = re.fullmatch(r"Heading ([1-6])", styles.get(item.get('styleId'), '') or '', re.IGNORECASE)
        if match and text.strip(): text = f"{'#' * int(match.group(1))} {text}"
        start = len(entries)
        append_block(lines, entries, item['sourceLocation'], 'paragraph', text)
        if len(entries) > start:
            entries[-1].update({key: item[key] for key in ('sourcePart', 'structuralPath', 'story', 'elementId', 'visualParent')})
    # Stored labels remain explicitly attributed to the visual occurrence;
    # publishing their bytes is not verification of chart layout or values.
    for visual in inventory['visuals']:
        for label in visual['labels']:
            start = len(entries)
            append_block(lines, entries, label['sourceLocation'], 'stored-visual-label', label['text'])
            if len(entries) > start:
                entries[-1].update({key: label[key] for key in ('sourcePart', 'structuralPath', 'story', 'elementId', 'visualParent', 'basis')})
    from visual_source_contract import VisualAssets
    import zipfile
    assets = VisualAssets()
    with zipfile.ZipFile(path) as package:
        for visual in inventory['visuals']:
            location = {key: visual[key] for key in ('sourcePart', 'structuralPath', 'story', 'elementId', 'sourceLocation')}
            location.update(unitKind='docx-element', contextSha256=visual['candidateSha256'])
            marker = None
            if visual.get('imageOnly'):
                picture = visual['images'][0]
                data = package.read(picture['sourcePart'])
                if hashlib.sha256(data).hexdigest() != picture['sha256']: raise ValueError('DOCX media changed during extraction.')
                mime = 'image/png' if data.startswith(b'\x89PNG\r\n\x1a\n') else 'image/jpeg' if data.startswith(b'\xff\xd8\xff') else None
                if mime:
                    marker = assets.add(data, mime, {**location, 'viewingBasis': 'Original embedded image bytes; source crop, transform and layout still require occurrence review.'})
            if marker is None:
                payload = json.dumps({key: visual[key] for key in ('candidateSha256', 'dependencies', 'dependencyTypes')}, sort_keys=True).encode()
                marker = assets.candidate(payload, location, 'DOCX occurrence requires visual identification and verified derivative mapping.')
            append_block(lines, entries, visual['sourceLocation'], 'visual-marker', marker)
            entries[-1].update(location)
    for entry in entries: entry['unitKind'] = 'docx-element'
    if asset_files is not None: asset_files.update(assets.files)
    if metadata is not None:
        metadata.update(docxInventory=inventory, schemaVersion=6, sourceSha256=inventory['sourceSha256'], visualAssets=list(assets.records.values()))
    if file_fingerprint(path) != inventory['sourceSha256']: raise ValueError('DOCX changed during extraction.')
    return "\n".join(lines) + "\n", entries


def extract(path, format_name):
    if format_name == "rtf":
        return extract_rtf(path)
    if format_name == "csv":
        return extract_csv(path)
    if format_name == "excel":
        return extract_xlsx(path) if path.suffix.lower() == ".xlsx" else extract_xls(path)
    if format_name == "pdf":
        return extract_pdf(path)
    if format_name == "docx":
        return extract_docx(path)
    raise ValueError("No local extractor is available for this source format.")


def read_registry(path):
    return read_registry_file(path)


def save_state(project_root, registry, entry):
    save_registry_state(project_root, registry, entry)


def main():
    parser = argparse.ArgumentParser(description="Extract one approved local source for EditorLM.")
    parser.add_argument("--project-root", default=".", help="EditorLM project root (defaults to current folder).")
    parser.add_argument("--source", required=True, help="Relative source path beneath sources/.")
    parser.add_argument("--notebook-output-limits", help="Optional JSON object of notebook text output limits.")
    parser.add_argument("--restart-document", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    project_root = local_io_root(Path(args.project_root).resolve())
    relative_path = source_path(project_root, args.source)
    original = existing_project_path(project_root, relative_path)
    try:
        original.relative_to((project_root / "sources").resolve())
    except ValueError as error:
        raise SystemExit("--source must resolve inside sources/.") from error
    if not original.is_file():
        raise SystemExit(f"Source does not exist: {relative_path}")
    format_name = SUPPORTED[original.suffix.lower()]
    registry = read_registry(project_root / ".editorlm" / "state" / "source-registry.json")
    now = utc_now()
    input_sha256 = file_fingerprint(original)
    if registry['sources'].get(relative_path, {}).get('sourceSha256') != input_sha256:
        raise SystemExit('Source is not registered at this content version; wait for local registration before extraction.')
    original_record = deepcopy(registry['sources'][relative_path])
    restart = None
    if args.restart_document:
        from registry_state import require_document_restart
        if format_name == 'pdf':
            raise SystemExit('Use the OCR-aware queue for PDF reprocessing.')
        restart = require_document_restart(project_root, relative_path, original_record, 'extract')
    try:
        # Native re-extraction must not replace same-version corrected OCR text.
        # A valid OCR publication can be retained; the managed caller may still
        # continue an incomplete inventory without touching that transcription.
        prior = original_record.get('lastProcessed') or {}
        if format_name == 'pdf' and prior.get('sourceSha256') == input_sha256 and prior.get('ocrManifestPath'):
            from pdf_inventory_contract import valid_pdf_inventory
            old_map_path = existing_project_path(project_root, prior['locationMapPath'])
            old_text_path = existing_project_path(project_root, prior['parsedTextPath'])
            old_map = json.loads(old_map_path.read_text(encoding='utf-8'))
            if (file_fingerprint(old_map_path) != prior.get('locationMapSha256') or file_fingerprint(old_text_path) != prior.get('canonicalTextSha256')
                or old_map.get('sourcePath') != relative_path or old_map.get('canonicalTextSha256') != prior['canonicalTextSha256']
                or not valid_pdf_inventory(old_map.get('pdfInventory'), input_sha256) or file_fingerprint(original) != input_sha256):
                raise ValueError('Retained OCR publication is unavailable; recover it through OCR without replacing approved transcription with native extraction.')
            if os.environ.get('EDITORLM_SOURCE_OPERATION'):
                save_state(project_root, registry, dict(at=now, operation='pdf-reuse', relativePath=relative_path, outcome='reused'))
            print(f'Current OCR transcription and decisions retained for {console_safe(relative_path)}')
            return
        if (format_name == 'pdf' and prior.get('sourceSha256') == input_sha256
                and prior.get('kind') == 'pdf-extracted' and prior.get('canonicalTextSha256')
                and not (original_record.get('relocationRecovery') or {}).get('canonical')):
            from pdf_text import SavedPdfText
            saved = SavedPdfText(project_root, relative_path, original_record)
            if not saved.pages or file_fingerprint(original) != input_sha256:
                raise ValueError('Saved PDF text changed before reuse.')
            if os.environ.get('EDITORLM_SOURCE_OPERATION'):
                save_state(project_root, registry, dict(at=now, operation='pdf-reuse', relativePath=relative_path, outcome='reused'))
            print(f'Current PDF text retained for {console_safe(relative_path)}')
            return
        prior_visual_map = None
        if not restart and format_name in ("notebook", "pptx"):
            from visual_source_contract import valid_visual_map
            previous = registry["sources"].get(relative_path, {})
            processed = previous.get("lastProcessed") or {}
            if (previous.get("lastAttempt", {}).get("outcome") == "processed" and processed.get("processorVersion") == 2
                    and processed.get("sourceSha256") == input_sha256):
                try:
                    previous_map_path = existing_project_path(project_root, processed["locationMapPath"])
                    previous_map = json.loads(previous_map_path.read_text(encoding="utf-8"))
                    unchanged = (valid_visual_map(previous_map) and previous_map.get("sourcePath") == relative_path
                                 and previous_map.get("sourceSha256") == input_sha256
                                 and previous_map.get("canonicalTextSha256") == processed.get("canonicalTextSha256")
                                 and file_fingerprint(previous_map_path) == processed.get("locationMapSha256")
                                 and file_fingerprint(existing_project_path(project_root, processed["parsedTextPath"])) == processed.get("canonicalTextSha256"))
                    if unchanged:
                        prior_visual_map = {"path": processed["locationMapPath"], "sha256": processed["locationMapSha256"]}
                    unchanged = unchanged and previous_map.get("extractionRevision") == 2
                    if format_name == "notebook":
                        from notebook_source import output_limits
                        unchanged = unchanged and previous_map.get("notebookOutputLimits") == output_limits(json.loads(args.notebook_output_limits) if args.notebook_output_limits else None)
                    elif args.notebook_output_limits is not None:
                        unchanged = False
                    for asset in previous_map.get("visualAssets", []):
                        if "path" in asset:
                            asset_path = previous_map_path.parent / asset["path"]
                            asset_path.resolve().relative_to(previous_map_path.parent.resolve())
                            unchanged = unchanged and file_fingerprint(asset_path) == asset["sha256"]
                    if unchanged and file_fingerprint(original) == input_sha256:
                        print(f"Current extraction and visual reviews retained for {console_safe(relative_path)}")
                        return
                except (OSError, KeyError, ValueError):
                    pass  # Missing or changed publications must be extracted again.
        previous_pdf_inventory = None
        if format_name == 'pdf':
            from pdf_inventory import cached_inventory
            previous_pdf_inventory = cached_inventory(project_root, relative_path, original, registry)
        metadata = {}
        asset_files = {}
        if format_name == "notebook":
            from notebook_source import extract_notebook
            text, metadata, asset_files = extract_notebook(original, json.loads(args.notebook_output_limits) if args.notebook_output_limits else None)
            entries = metadata.pop("entries")
        elif format_name == "pptx":
            if args.notebook_output_limits is not None:
                raise ValueError("Notebook output limits require a notebook source.")
            from pptx_source import extract_pptx as extract_visual_pptx
            text, metadata, asset_files = extract_visual_pptx(original)
            entries = metadata.pop("entries")
        else:
            if args.notebook_output_limits is not None:
                raise ValueError("Notebook output limits require a notebook source.")
            with warnings.catch_warnings(record=True) as captured:
                warnings.simplefilter("always")
                if format_name == "html":
                    from html_source import extract_html
                    text, entries, metadata = extract_html(original)
                elif format_name == "email":
                    from email_source import extract_email
                    text, entries, metadata = extract_email(original, append_block)
                else:
                    text, entries = (extract_pdf(original, metadata, previous_pdf_inventory) if format_name == "pdf" else
                                     extract_docx(original, metadata, asset_files) if format_name == "docx" else
                                     extract_xlsx(original, metadata, asset_files) if original.suffix.lower() == ".xlsx" else
                                     extract_rtf(original, metadata) if format_name == "rtf" else extract(original, format_name))
            if captured:
                metadata["extractionWarnings"] = [str(w.message)[:1000] for w in captured]
        if format_name == 'pdf':
            from pdf_source import retain_registered_pdf_text
            lines = text.removesuffix('\n').split('\n')
            metadata['pdfAppearanceReviews'] = retain_registered_pdf_text(project_root, relative_path,
                registry['sources'][relative_path], metadata['pdfInventory'], lines, entries)
            text = '\n'.join(lines) + '\n'
        if prior_visual_map:
            metadata["priorVisualMap"] = prior_visual_map
        for entry in entries:
            page_match = re.fullmatch(r"page\[(\d+)\]", str(entry.get("sourceLocation", "")))
            if page_match:
                entry["sourcePath"] = relative_path
                entry["pageNumber"] = int(page_match.group(1))
        identifier = artifact_id(relative_path)
        # New immutable publication names keep a failed/restarted extraction from
        # overwriting the canonical snapshot still referenced by the registry.
        revision = "." + uuid.uuid4().hex
        parsed_relative = f".editorlm/processed/{identifier}/parsed-text{revision}.txt"
        map_relative = f".editorlm/processed/{identifier}/location-map{revision}.json"
        parsed_path = project_root / Path(*PurePosixPath(parsed_relative).parts)
        map_path = project_root / Path(*PurePosixPath(map_relative).parts)
        directory = ensure_managed_directory(project_root, 'processed', identifier)
        if asset_files:
            images = directory / 'images'
            images.mkdir(exist_ok=True)
            images.resolve(strict=True).relative_to(directory.resolve(strict=True))
            for asset_relative, asset_bytes in asset_files.items():
                target = directory / asset_relative
                if target.parent != images:
                    raise ValueError("Unexpected visual asset location.")
                publish_immutable(target, asset_bytes, "Registered visual asset bytes changed.")
        if file_fingerprint(original) != input_sha256:
            raise ValueError("Source changed during extraction.")
        parsed_path.write_text(text, encoding="utf-8")
        map_path.write_text(json.dumps({
            "schemaVersion": 4,
            **metadata,
            "format": format_name,
            "sourcePath": relative_path,
            "parsedTextPath": parsed_relative,
            "entries": entries,
        }, indent=2) + "\n", encoding="utf-8")
        stats = original.stat()
        registry["sources"][relative_path] = {
            **registry['sources'][relative_path],
            "format": format_name,
            "lastProcessed": {
                "sourceSha256": input_sha256,
                "sourceModifiedAtMs": stats.st_mtime_ns / 1_000_000,
                "sourceSizeBytes": stats.st_size,
                "processedAt": now,
                "processorVersion": 4 if format_name in ("docx", "rtf") else 2 if format_name in ("pdf", "notebook", "pptx", "csv") or original.suffix.lower() == ".xlsx" else 1,
                "kind": f"{format_name}-extracted",
                **({"sourceContainer": "xlsx"} if original.suffix.lower() == ".xlsx" else {}),
                "characterCount": len(text),
                "lineCount": len(text.splitlines()),
                "estimatedTokenCount": max(1, (len(text) + 3) // 4) if text else 0,
                "structuralUnitCount": len(entries),
                "parsedTextPath": parsed_relative,
                "locationMapPath": map_relative,
            },
            "lastAttempt": {"at": now, "outcome": "processed"},
        }
        save_state(project_root, registry, {
            "at": now,
            "operation": f"{format_name}-extraction",
            **({"documentRestart": restart} if restart else {}),
            "relativePath": relative_path,
            "outcome": "processed",
            "sourceSizeBytes": stats.st_size,
            "expectedMapSha256": (original_record.get("lastProcessed") or {}).get("locationMapSha256"),
        })
        print(f"Extracted {console_safe(relative_path)} to {parsed_relative}")
    except Exception as error:
        existing = original_record
        registry["sources"][relative_path] = {
            **existing,
            "format": format_name,
            "lastProcessed": existing.get("lastProcessed"),
            "lastAttempt": {"at": now, "outcome": "failed", "error": str(error)},
        }
        save_state(project_root, registry, {
            "at": now,
            "operation": f"{format_name}-extraction",
            "relativePath": relative_path,
            "outcome": "failed",
            "error": str(error),
        })
        raise SystemExit(f"EditorLM extraction failed: {error}") from error


if __name__ == "__main__":
    main()
