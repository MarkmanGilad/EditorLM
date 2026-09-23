#!/usr/bin/env python
"""EditorLM readable-text pipeline for one approved PDF or image source."""

from registry_state import save_registry_state, registry_lock, read_registry_file
from source_state import source_content_binding
import argparse
import hashlib
import io
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from project_layout import require_evidence_source, existing_project_path
from runtime_guard import verify_managed_runtime

verify_managed_runtime()


SCHEMA_VERSION = 2
PROCESSOR_VERSION = 9
OCR_DPI = 300
DEFAULT_LANGUAGES = "eng+heb"
LOW_CONFIDENCE = 70.0
REUSABLE_OCR_PROCESSOR_VERSIONS = {4, 5, 6, 7, 8, PROCESSOR_VERSION}
EXPECTED_TESSDATA_HASHES = {
    "eng": "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2",
    "heb": "11f9e43ab227f786352a50f75c94c2e9906f1baba86d93276da19da7ce0904db",
    "osd": "9cf5d576fcc47564f11265841e5ca839001e7e6f38ff7f7aacf46d15a96b00ff",
}
SUPPORTED_IMAGES = {".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp"}
SUPPORTED = SUPPORTED_IMAGES | {".pdf"}


class SourceRegistrationPending(ValueError):
    code = 'source_registration_pending'


class SourceReviewRouteConflict(ValueError):
    code = 'source_review_route_conflict'


def utc_now():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def clean(value):
    return re.sub(r"\s+", " ", str(value)).strip()


def console_safe(value):
    encoding = sys.stdout.encoding or "utf-8"
    return str(value).encode(encoding, errors="backslashreplace").decode(encoding)


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def source_path(project_root, value):
    relative_path = require_evidence_source(project_root, value)
    path = PurePosixPath(relative_path)
    if path.suffix.lower() not in SUPPORTED:
        raise ValueError("OCR accepts only PDF or supported image sources.")
    return path.as_posix()


def artifact_id(relative_path):
    stem = PurePosixPath(relative_path).stem
    slug = re.sub(r"[^A-Za-z0-9]+", "-", stem).strip("-").lower() or "source"
    digest = hashlib.sha256(relative_path.encode("utf-8")).hexdigest()[:12]
    return f"{slug}--{digest}"


def file_fingerprint(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def relative_artifact(project_root, path):
    return path.relative_to(project_root).as_posix()


def read_registry(path):
    return read_registry_file(path)


def save_state(project_root, registry, entry):
    save_registry_state(project_root, registry, entry)


def runtime_command():
    override = os.environ.get("EDITORLM_TESSERACT_COMMAND_JSON")
    if override:
        marker = Path(os.environ.get("EDITORLM_OCR_TEST_FIXTURE", ""))
        if marker.name != ".editorlm-ocr-test-fixture" or not marker.is_file():
            raise ValueError("The Tesseract command override is available only to EditorLM's automated OCR tests.")
        command = json.loads(override)
        if not isinstance(command, list) or not command or not all(isinstance(item, str) and item for item in command):
            raise ValueError("EDITORLM_TESSERACT_COMMAND_JSON must be a non-empty JSON string array.")
        script = Path(command[-1]).resolve()
        if script.parent != marker.parent.resolve():
            raise ValueError("The automated OCR command must belong to its marked test fixture.")
        executable = Path(command[0]) if len(command) == 1 else None
        tessdata = Path(os.environ.get("EDITORLM_TESSDATA_DIR", ""))
        return command, tessdata, executable

    version = "5.5.3"
    if sys.platform == "win32":
        root = Path(os.environ.get("LOCALAPPDATA", "")) / "EditorLM" / "runtime" / "ocr" / f"tesseract-{version}"
        executable = root / "tesseract.exe"
    elif sys.platform == "darwin":
        root = Path.home() / "Library" / "Application Support" / "EditorLM" / "runtime" / "ocr" / f"tesseract-{version}"
        executable = root / "bin" / "tesseract"
    else:
        root = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "EditorLM" / "runtime" / "ocr" / f"tesseract-{version}"
        executable = root / "bin" / "tesseract"
    tessdata = Path(os.environ.get("EDITORLM_TESSDATA_DIR", str(root / "tessdata")))
    return [str(executable)], tessdata, executable


def verify_runtime(languages=DEFAULT_LANGUAGES):
    command, tessdata, executable = runtime_command()
    test_override = bool(os.environ.get("EDITORLM_TESSERACT_COMMAND_JSON"))
    if executable is not None and not executable.is_file():
        raise RuntimeError("EditorLM OCR runtime is unavailable. Repair or update the EditorLM installation.")
    language_hashes = []
    expected_hashes = dict(EXPECTED_TESSDATA_HASHES)
    installed_manifest = tessdata / "editorlm-languages.json"
    if installed_manifest.is_file():
        installed = json.loads(installed_manifest.read_text(encoding="utf-8"))
        if installed.get("schemaVersion") != 1:
            raise RuntimeError("ocr_language_invalid: unsupported installed language manifest")
        for code, record in installed.get("languages", {}).items():
            if not re.fullmatch(r"[a-z]{3}(?:_[a-z]{3,8})?", code) or not isinstance(record, dict) or not re.fullmatch(r"[a-f0-9]{64}", record.get("sha256", "")):
                raise RuntimeError("ocr_language_invalid: invalid installed language receipt")
            if code not in EXPECTED_TESSDATA_HASHES:
                expected_hashes[code] = record["sha256"]
    for language in [*languages.split("+"), "osd"]:
        language_path = tessdata / f"{language}.traineddata"
        if not language_path.is_file():
            raise RuntimeError(f"ocr_language_missing: {language}.traineddata; install its language package with EditorLM")
        language_hash = file_fingerprint(language_path)
        if not test_override and language_hash != expected_hashes.get(language):
            raise RuntimeError(f"ocr_language_invalid: {language}.traineddata; repair its language package with EditorLM")
        language_hashes.append(f"{language}:{language_hash}")
    result = subprocess.run(command + ["--version"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if result.returncode != 0:
        raise RuntimeError("EditorLM could not start its Tesseract OCR runtime.")
    first_line = (result.stdout or result.stderr).splitlines()
    version = first_line[0].strip() if first_line else "Tesseract 5"
    if not re.search(r"tesseract\s+v?5(?:\.|\b)", version, re.IGNORECASE):
        raise RuntimeError(f"EditorLM requires Tesseract 5; found: {version}")
    available = subprocess.run(command + ["--tessdata-dir", str(tessdata), "--list-langs"],
                               capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
    recognized = {line.strip() for line in (available.stdout + "\n" + available.stderr).splitlines()}
    if available.returncode != 0 or not set([*languages.split("+"), "osd"]).issubset(recognized):
        raise RuntimeError("ocr_language_unrecognized: Tesseract cannot load the selected language data")
    runtime_signature = hashlib.sha256(
        f"{version}|{languages}|{OCR_DPI}|{'|'.join(language_hashes)}".encode("utf-8")
    ).hexdigest()
    return command, tessdata, version, runtime_signature


def language_data_provenance(tessdata, languages):
    if tessdata is None:
        return []
    receipt_path = tessdata / "editorlm-languages.json"
    installed = json.loads(receipt_path.read_text(encoding="utf-8")) if receipt_path.is_file() else {}
    return [{"language": code, "sha256": file_fingerprint(tessdata / f"{code}.traineddata"),
             "packageId": installed.get("languages", {}).get(code, {}).get("packageId", "editorlm.core"),
             "packageVersion": installed.get("languages", {}).get(code, {}).get("version")}
            for code in sorted(set([*languages.split("+"), "osd"]))]


def _invoke_tesseract(command, tessdata, arguments, cwd=None):
    result = subprocess.run(
        command + arguments,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env={**os.environ, "TESSDATA_PREFIX": str(tessdata)},
        cwd=str(cwd) if cwd else None,
    )
    if result.returncode != 0:
        detail = clean(result.stderr or result.stdout)[:500]
        raise RuntimeError(f"Tesseract OCR failed: {detail or 'unknown error'}")
    return result


def run_tesseract(command, tessdata, arguments, cwd=None):
    # Tesseract's Windows file APIs do not reliably support long paths, even
    # when Python can create the artifact directories. Keep final paths intact;
    # stage only this invocation's input/output in the project's temporary area.
    image_path = Path(cwd or Path.cwd()) / arguments[0]
    output_base = None if arguments[1] == "stdout" else Path(cwd or Path.cwd()) / arguments[1]
    paths = [image_path, *([output_base] if output_base else [])]
    if sys.platform != "win32" or all(len(str(value.resolve())) < 240 for value in paths):
        return _invoke_tesseract(command, tessdata, arguments, cwd)
    temporary_root = Path(cwd or Path.cwd()) / ".editorlm" / "tmp"
    temporary_root.mkdir(parents=True, exist_ok=True)
    # Windows may briefly retain a handle after Tesseract exits. Cleanup must
    # not replace the engine's result/error; orientation failures are recoverable.
    with tempfile.TemporaryDirectory(prefix="ocr-", dir=temporary_root, ignore_cleanup_errors=True) as temporary:
        stage = Path(temporary)
        if len(str(stage / "input.png")) >= 240:
            raise RuntimeError("The project path is too long for the installed Windows OCR engine. Use a shorter project path.")
        shutil.copyfile(image_path, stage / "input.png")
        staged_arguments = ["input.png", "stdout" if output_base is None else "output", *arguments[2:]]
        result = _invoke_tesseract(command, tessdata, staged_arguments, stage)
        if output_base is not None:
            for suffix in (".txt", ".tsv"):
                generated = stage / ("output" + suffix)
                if generated.is_file():
                    shutil.copyfile(generated, output_base.with_suffix(suffix))
        return result


def relative_tesseract_path(project_root, path):
    try:
        return str(path.relative_to(project_root))
    except ValueError:
        return str(path)


def orient_image(project_root, image, image_path, command, tessdata):
    try:
        result = run_tesseract(command, tessdata, [
            relative_tesseract_path(project_root, image_path), "stdout", "--tessdata-dir", str(tessdata),
            "-l", "osd", "--psm", "0",
        ], project_root)
        match = re.search(r"Rotate:\s*(0|90|180|270)", result.stdout + "\n" + result.stderr)
        rotation = int(match.group(1)) if match else 0
        if rotation:
            image = image.rotate(-rotation, expand=True)
            image.save(image_path, format="PNG")
        return image, rotation
    except RuntimeError:
        return image, 0


def parse_tsv(path):
    words = []
    if not path.is_file():
        return words
    with path.open("r", encoding="utf-8-sig", errors="replace") as handle:
        next(handle, None)
        for line in handle:
            fields = line.rstrip("\r\n").split("\t", 11)
            if len(fields) != 12 or fields[0] != "5":
                continue
            text = clean(fields[11])
            if not text:
                continue
            try:
                confidence = float(fields[10])
                left, top, width, height = map(int, fields[6:10])
            except ValueError:
                continue
            if confidence < 0:
                continue
            words.append({
                "text": text,
                "confidence": confidence,
                "bbox": {"left": left, "top": top, "width": width, "height": height},
            })
    return words


def ocr_image(project_root, image_path, raw_base, command, tessdata, languages=DEFAULT_LANGUAGES):
    raw_base.parent.mkdir(parents=True, exist_ok=True)
    run_tesseract(command, tessdata, [
        relative_tesseract_path(project_root, image_path), relative_tesseract_path(project_root, raw_base), "--tessdata-dir", str(tessdata),
        "-l", languages, "--oem", "1", "--psm", "3", "txt", "tsv",
    ], project_root)
    text_path = raw_base.with_suffix(".txt")
    tsv_path = raw_base.with_suffix(".tsv")
    if not text_path.is_file() or not tsv_path.is_file():
        raise RuntimeError("Tesseract did not create the required text and TSV artifacts.")
    return text_path.read_text(encoding="utf-8", errors="replace"), parse_tsv(tsv_path)


def is_content_token(value):
    return bool(re.search(r"[A-Za-z\u0590-\u05ff\d]", value))


def page_quality(words):
    content = [word for word in words if is_content_token(word["text"])]
    low = [word for word in content if word["confidence"] < LOW_CONFIDENCE]
    return {
        "contentTokenCount": len(content),
        "lowContentTokenCount": len(low),
        "lowContentRate": (len(low) / len(content)) if content else None,
    }, low


def text_anomalies(text, quality, low):
    reasons = []
    normalized = clean(text)
    content_count = quality["contentTokenCount"]
    if not normalized:
        reasons.append("empty-output")
    printable = sum(character.isalnum() or character.isspace() or character in ".,;:!?()[]{}'\"-/" for character in normalized)
    if normalized and printable / len(normalized) < 0.75:
        reasons.append("character-noise")
    if content_count and len(low) * 5 > content_count:
        reasons.append("low-confidence-rate")
    return reasons


def selectable_text(page):
    layout = page.extract_text(extraction_mode="layout") or ""
    plain = page.extract_text() or ""
    return plain if len(clean(plain)) > len(clean(layout)) else layout


def selectable_is_usable(text):
    normalized = clean(text)
    if len(normalized) < 40:
        return False
    readable = sum(character.isalnum() or character.isspace() or character in ".,;:!?()[]{}'\"-/" for character in normalized)
    return readable / len(normalized) >= 0.75


def save_pdf_page(pdf_path, page_index, output_path):
    try:
        import pypdfium2 as pdfium
    except ImportError as error:
        raise RuntimeError("EditorLM's private runtime is missing the pinned PDF renderer.") from error
    document = pdfium.PdfDocument(str(pdf_path))
    try:
        page = document[page_index]
        bitmap = page.render(scale=OCR_DPI / 72, draw_annots=True)
        image = bitmap.to_pil().convert("RGB")
        output_path.parent.mkdir(parents=True, exist_ok=True)
        image.save(output_path, format="PNG")
        return image
    finally:
        document.close()


def image_frames(path):
    from PIL import Image, ImageOps, ImageSequence
    image = Image.open(path)
    try:
        frames = []
        for frame in ImageSequence.Iterator(image):
            frames.append(ImageOps.exif_transpose(frame.copy()).convert("RGB"))
        return frames
    finally:
        image.close()


def page_paths(project_root, ocr_root, page_number):
    stem = f"page-{page_number:04d}"
    return {
        "image": ocr_root / "pages" / f"{stem}.png",
        "rawBase": ocr_root / "raw" / stem,
        "rawText": ocr_root / "raw" / f"{stem}.txt",
        "rawTsv": ocr_root / "raw" / f"{stem}.tsv",
    }


def reusable_page_field(previous, field, project_root):
    try:
        value = previous.get(field)
        if not isinstance(value, str): return False
        target = existing_project_path(project_root, value)
        expected = (previous.get('artifactHashes') or {}).get(field)
        return target.is_file() and (expected is None or file_fingerprint(target) == expected)
    except FileNotFoundError:
        return False


def reusable_page(previous, expected_mode, project_root):
    if not previous or previous.get("mode") != expected_mode:
        return False
    fields = ['rawTextPath'] + ([] if expected_mode == 'selectable' else ['imagePath']) + (['rawTsvPath'] if expected_mode == 'ocr' else [])
    return all(reusable_page_field(previous, field, project_root) for field in fields)


def correction_resolves_page(correction, mode):
    if not correction:
        return False
    status = correction.get("status")
    return status in {"corrected", "unresolved"} or (status == "confirmed" and mode == "ocr")


def build_review_queue(project_root, manifest, corrections):
    queue = []
    review_pages = [page for page in manifest["pages"] if page["mode"] in {"ocr", "agent-vision"}]
    qualities = {}
    for page in review_pages:
        if page["mode"] != "ocr":
            continue
        raw_tsv = project_root / Path(*PurePosixPath(page["rawTsvPath"]).parts)
        words = parse_tsv(raw_tsv)
        quality, low = page_quality(words)
        qualities[page["page"]] = (quality, low)

    for page in review_pages:
        item_id = f"page-{page['page']:04d}"
        raw_text = project_root / Path(*PurePosixPath(page["rawTextPath"]).parts)
        text = raw_text.read_text(encoding="utf-8", errors="replace")
        if page["mode"] == "agent-vision":
            reasons, low = ["agent-vision-transcription"], []
            quality = None
        else:
            quality, low = qualities[page["page"]]
            reasons = text_anomalies(text, quality, low)
            page["ocrQuality"] = quality
        reasons = list(dict.fromkeys(reasons))
        page["ocrReviewReasons"] = reasons
        if correction_resolves_page(corrections.get(item_id), page["mode"]):
            continue
        if reasons:
            unusable = any(reason in {"empty-output", "character-noise"} for reason in reasons)
            queue.append({
                "id": item_id,
                "page": page["page"],
                "reasons": reasons,
                "ocrReviewRequired": True,
                "ocrUnusable": unusable,
                "imagePath": page["imagePath"],
                "rawTextPath": page["rawTextPath"],
                "lowConfidenceRegions": low,
            })
    return queue


def review_markdown(source, queue, complete=False, unresolved=0, corrections=None):
    body = review_markdown_queue(source, queue, complete, unresolved)
    corrections = corrections or {}
    initiated = [(item_id, item) for item_id, item in corrections.items() if item.get('agentInitiated')]
    replaced = [(item_id, item) for item_id, item in corrections.items() if item.get('supersedes')]
    if initiated:
        body += '\n## Agent-initiated page reviews\n\n' + ''.join(f"- {item_id}: {item['status']}\n" for item_id, item in initiated)
    if replaced:
        body += '\n## Replaced decisions\n\n' + ''.join(f"- {item_id}: {item['supersedes']} -> {item['decisionHash']}\n" for item_id, item in replaced)
    return body


def review_markdown_queue(source, queue, complete=False, unresolved=0):
    if not queue and not complete:
        return f"# Readable Text Review\n\nSource: {source}\n\nNo required OCR review items. This is not visual verification; independent appearance obligations remain in source coverage.\n"
    if complete:
        suffix = f" with {unresolved} unresolved page(s)" if unresolved else ""
        return f"# Readable Text Review\n\nReview complete{suffix}. The canonical reviewed text is parsed-text.txt.\n"
    lines = [
        "# Readable Text Review", "",
        f"Source: {source}", "",
        "Compare every queued page with its rendered image. Add one JSON object per line to ocr/corrections.jsonl. An agent-vision item requires corrected with the complete visible page transcription, or unresolved with a short note and any readable text. An OCR item may also use confirmed. Never guess.", "",
    ]
    for item in queue:
        lines.extend([f"- {item['id']} — {', '.join(item['reasons'])}; image {item['imagePath']}; raw text {item['rawTextPath']}"])
    return "\n".join(lines) + "\n"


def parse_page_selection(value):
    selected = set()
    if not value:
        return selected
    for part in value.split(","):
        part = part.strip()
        if not part:
            raise ValueError("Agent-vision page selection contains an empty item.")
        if "-" in part:
            start_text, end_text = part.split("-", 1)
            start, end = int(start_text), int(end_text)
            if start < 1 or end < start:
                raise ValueError("Agent-vision page ranges must use positive ascending page numbers.")
            selected.update(range(start, end + 1))
        else:
            page = int(part)
            if page < 1:
                raise ValueError("Agent-vision page numbers must be positive.")
            selected.add(page)
    return selected


def registered_ocr_manifest(project_root, record):
    pending = record.get('ocrPending') or {}
    processed = record.get('lastProcessed') or {}
    pointer = pending.get('reviewQueuePath') or processed.get('ocrManifestPath')
    if not pointer and processed.get('locationMapPath'):
        location = json.loads(existing_project_path(project_root, processed['locationMapPath']).read_text(encoding='utf-8'))
        pointer = location.get('ocrManifestPath')
    if not pointer: return None
    try: return existing_project_path(project_root, str(PurePosixPath(pointer).parent / 'manifest.json'))
    except FileNotFoundError: return None


def preflight_review_routes(project_root, relative_path, record, page_inputs, vision_pages, explicit_pages):
    """Read-only safety check under the caller's source lock, before runtime/render/write.

    A route change is not a review operation. Unchanged selectable text has a
    narrow explicit-page exception. Empty, undecided vision preparation may be
    abandoned for OCR only after checking its retained and published evidence.
    """
    binding = source_content_binding(record)
    published, pending = record.get('lastProcessed') or {}, record.get('ocrPending') or {}
    has_canonical = any(published.get(key) for key in ('parsedTextPath', 'locationMapPath', 'canonicalTextSha256'))
    has_canonical = has_canonical or published.get('kind') not in (None, 'metadata-recorded')
    pointer = pending.get('reviewQueuePath') or published.get('ocrManifestPath')
    previous, decisions, queued = {}, {}, set()
    if pointer:
        try:
            path = registered_ocr_manifest(project_root, record)
            if path is None: raise ValueError('missing manifest')
            manifest = json.loads(path.read_text(encoding='utf-8'))
            if (not isinstance(manifest, dict) or manifest.get('sourceBinding') != binding or manifest.get('sourceFingerprint') != record['sourceSha256']
                    or manifest.get('sourcePath') != relative_path or manifest.get('processorVersion') not in REUSABLE_OCR_PROCESSOR_VERSIONS):
                raise ValueError('invalid manifest identity')
            pages = manifest['pages']
            if (not isinstance(pages, list) or len(pages) != len(page_inputs)
                    or any(not isinstance(p, dict) or type(p.get('page')) is not int or p['page'] != i
                    or p.get('mode') not in ('ocr', 'selectable', 'agent-vision') for i, p in enumerate(pages, 1))):
                raise ValueError('invalid page inventory')
            previous = {p['page']: p for p in pages}
            decisions = read_corrections(path.parent / 'corrections.jsonl')
            try:
                queue = json.loads((path.parent / 'review-queue.json').read_text(encoding='utf-8'))
            except FileNotFoundError:
                # A same-mode recovery can rebuild this derived queue from the
                # bound manifest and decisions. It cannot authorize a route change.
                if any(previous[n]['mode'] != ('agent-vision' if n in vision_pages else 'selectable' if selectable_is_usable(t) else 'ocr') for n, t in page_inputs):
                    raise ValueError('missing queue for route change')
            else:
                if not isinstance(queue, dict) or queue.get('sourceBinding') != binding:
                    raise ValueError('invalid queue identity')
                if (not isinstance(queue.get('items'), list) or any(not isinstance(item, dict)
                        or not isinstance(item.get('id'), str) or not item['id'] for item in queue['items'])):
                    raise ValueError('invalid queue items')
                queued = {item['id'] for item in queue['items']}
        except (OSError, ValueError, TypeError, KeyError) as error:
            raise SourceReviewRouteConflict('Stored OCR review decisions are missing or lack valid metadata; preserve the canonical text and restore the review metadata before rerunning OCR.') from error

    native_baselines, conflicts = {}, []
    canonical = None
    def canonical_page(number, expected_kind=None):
        nonlocal canonical
        if canonical is None:
            text_path = existing_project_path(project_root, published['parsedTextPath'])
            map_path = existing_project_path(project_root, published['locationMapPath'])
            mapping = json.loads(map_path.read_text(encoding='utf-8'))
            if (not isinstance(mapping, dict) or published.get('sourceSha256') != record['sourceSha256'] or mapping.get('sourceSha256') != record['sourceSha256']
                    or mapping.get('sourcePath') != relative_path or file_fingerprint(text_path) != published.get('canonicalTextSha256')
                    or file_fingerprint(map_path) != published.get('locationMapSha256')
                    or mapping.get('canonicalTextSha256') != published.get('canonicalTextSha256')):
                raise ValueError('invalid canonical identity')
            if not isinstance(mapping.get('entries'), list) or any(not isinstance(entry, dict) for entry in mapping['entries']):
                raise ValueError('invalid canonical entries')
            canonical = (text_path.read_text(encoding='utf-8').splitlines(), mapping['entries'])
        lines, entries = canonical
        entries = [e for e in entries if e.get('sourceLocation') == f'page[{number}]'
                   and e.get('kind') not in ('pdf-appearance-review', 'alternative-result')]
        if not entries and expected_kind is None: return ''
        allowed_kinds = (expected_kind,) if expected_kind else ('pdf-page', 'pdf-selectable')
        if len(entries) != 1 or entries[0].get('kind') not in allowed_kinds:
            raise ValueError('not unchanged native text')
        entry = entries[0]; start, end = entry.get('parsedTextLineStart'), entry.get('parsedTextLineEnd')
        if type(start) is not int or type(end) is not int or not 1 <= start <= end <= len(lines):
            raise ValueError('invalid canonical page range')
        return '\n'.join(lines[start - 1:end])

    for number, selected in page_inputs:
        mode = 'agent-vision' if number in vision_pages else 'selectable' if selectable_is_usable(selected) else 'ocr'
        old = previous.get(number)
        item_id = f'page-{number:04d}'
        if old and old['mode'] == mode:
            if old.get('nativeTextBaseline') is not None:
                baseline = old['nativeTextBaseline']
                if (mode != 'agent-vision' or not isinstance(baseline, dict) or baseline.get('kind') != 'pdf-selectable'
                        or baseline.get('sha256') != hashlib.sha256((selected.strip() + '\n').encode('utf-8')).hexdigest()):
                    conflicts.append(number)
                else: native_baselines[number] = baseline
            continue
        if old and old['mode'] == 'agent-vision' and mode == 'ocr':
            try:
                if item_id in decisions or 'nativeTextBaseline' in old:
                    raise ValueError('protected vision evidence')
                if not (path.parent / 'corrections.jsonl').is_file():
                    raise ValueError('missing decision log')
                raw_path = existing_project_path(project_root, old['rawTextPath'])
                hashes = old.get('artifactHashes')
                if (not isinstance(hashes, dict) or hashes.get('rawTextPath') != file_fingerprint(raw_path)
                        or raw_path.read_text(encoding='utf-8').strip()):
                    raise ValueError('nonempty or unverifiable vision text')
                if has_canonical and canonical_page(number, 'agent-vision-unreviewed').strip():
                    raise ValueError('protected canonical vision text')
                continue
            except (OSError, ValueError, KeyError, TypeError):
                conflicts.append(number); continue
        if old and old['mode'] != 'selectable':
            # Includes empty OCR already queued and protected unselected vision pages.
            conflicts.append(number); continue
        if mode == 'agent-vision' and selectable_is_usable(selected) and number in explicit_pages:
            try:
                if item_id in decisions: raise ValueError('protected decision')
                if has_canonical and clean(canonical_page(number)) != clean(selected):
                    raise ValueError('canonical page differs from selectable baseline')
                if old and not has_canonical: raise ValueError('missing canonical baseline')
                native_baselines[number] = {'kind': 'pdf-selectable',
                    'sha256': hashlib.sha256((selected.strip() + '\n').encode('utf-8')).hexdigest()}
                continue
            except (OSError, ValueError, KeyError, TypeError):
                conflicts.append(number); continue
        if old:
            conflicts.append(number)
        elif has_canonical and not pointer:
            # A prior canonical map is evidence too, even before the first OCR manifest.
            try:
                prior_text = canonical_page(number)
                if clean(prior_text) and (mode != 'selectable' or clean(prior_text) != clean(selected)):
                    raise ValueError('cannot replace canonical text')
            except (OSError, ValueError, KeyError, TypeError):
                conflicts.append(number)
    if conflicts:
        listed = ', '.join(map(str, conflicts[:20])) + (' ...' if len(conflicts) > 20 else '')
        review = any(f'page-{number:04d}' in queued - decisions.keys() for number in conflicts)
        action = 'Review the existing pending queue; do not prepare these pages again.' if review else 'No supported route change is available for these pages; preserve their text and decisions.'
        raise SourceReviewRouteConflict(f'Review route conflict on pages {listed}. {action}')
    return native_baselines


def process_ocr(project_root, relative_path, original, registry, agent_vision=False, agent_vision_pages=None, selected_languages=DEFAULT_LANGUAGES):
    if registry['sources'].get(relative_path, {}).get('sourceSha256') != file_fingerprint(original):
        raise SourceRegistrationPending('Source is not registered at this content version; wait for local registration before OCR.')
    suffix = original.suffix.lower()
    if suffix == ".pdf":
        from pypdf import PdfReader
        reader = PdfReader(original, strict=False)
        page_inputs = [(number, selectable_text(page)) for number, page in enumerate(reader.pages, start=1)]
        image_inputs = None
    else:
        frames = image_frames(original)
        page_inputs = [(number, "") for number in range(1, len(frames) + 1)]
        image_inputs = frames

    requested_vision_pages = set(range(1, len(page_inputs) + 1)) if agent_vision else set(agent_vision_pages or set())
    invalid_pages = sorted(requested_vision_pages - set(range(1, len(page_inputs) + 1)))
    if invalid_pages:
        raise ValueError(f"Agent-vision page selection is outside the source: {invalid_pages}")
    non_selectable_pages = {
        number for number, selected_text in page_inputs
        if not (suffix == ".pdf" and selectable_is_usable(selected_text))
    }
    # Explicit page selection also covers selectable text that needs visual checking.
    # Whole-source vision mode still preserves usable selectable pages by default.
    vision_pages = requested_vision_pages if agent_vision_pages else requested_vision_pages & non_selectable_pages
    ocr_pages = non_selectable_pages - vision_pages
    native_baselines = preflight_review_routes(project_root, relative_path, registry['sources'][relative_path],
        page_inputs, vision_pages, set(agent_vision_pages or set()))
    if ocr_pages:
        command, tessdata, ocr_engine_version, ocr_runtime_signature = verify_runtime(selected_languages)
    else:
        command, tessdata = None, None
        ocr_engine_version, ocr_runtime_signature = None, None
    if vision_pages and ocr_pages:
        recognition_mode = "mixed"
        engine_version = f"{ocr_engine_version}; Codex agent vision"
        languages = f"{selected_languages}; agent-selected"
    elif vision_pages:
        recognition_mode = "agent-vision"
        engine_version = "Codex agent vision"
        languages = "agent-selected"
    else:
        recognition_mode = "local-ocr"
        engine_version = ocr_engine_version
        languages = selected_languages
    runtime_signature = hashlib.sha256(
        f"{recognition_mode}|{ocr_runtime_signature or 'none'}|{','.join(map(str, sorted(vision_pages)))}|{PROCESSOR_VERSION}|{OCR_DPI}".encode("utf-8")
    ).hexdigest()
    fingerprint = file_fingerprint(original)
    identifier = artifact_id(relative_path)
    artifact_root = project_root / ".editorlm" / "processed" / identifier
    binding = source_content_binding(registry['sources'][relative_path])
    identity_key = hashlib.sha256((binding['sourceId'] + '\0' + binding['versionId']).encode('utf-8')).hexdigest()
    ocr_root = artifact_root / "ocr" / identity_key / runtime_signature
    manifest_path = ocr_root / "manifest.json"
    previous, previous_corrections = {}, {}
    registered_manifest = registered_ocr_manifest(project_root, registry['sources'][relative_path])
    record = registry['sources'][relative_path]
    published = record.get('lastProcessed') or {}
    pending = record.get('ocrPending') or {}
    registered_pointer = pending.get('reviewQueuePath') or published.get('ocrManifestPath')
    # A vanished current manifest is not permission to fall back to an older
    # cache's review decisions. Unreviewed input may be recognized afresh.
    candidates = [registered_manifest] if registered_pointer else [manifest_path]
    candidates = [value for value in candidates if value is not None]
    previous_manifest_path = None
    reusable_previous_runtime = False
    for candidate_path in candidates:
        try:
            candidate = json.loads(candidate_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            continue
        reusable_ocr_runtime = not ocr_pages or candidate.get("ocrRuntimeSignature") == ocr_runtime_signature
        if (candidate.get("sourceBinding") == binding and candidate.get("sourceFingerprint") == fingerprint
                and candidate.get("processorVersion") in REUSABLE_OCR_PROCESSOR_VERSIONS):
            previous = {page["page"]: page for page in candidate.get("pages", [])}
            previous_corrections = read_corrections(candidate_path.parent / 'corrections.jsonl')
            previous_manifest_path = candidate_path
            reusable_previous_runtime = reusable_ocr_runtime
            break
    processed = registry['sources'][relative_path].get('lastProcessed') or {}
    previously_resolved = max(processed.get('ocrRecordedDecisionCount', 0), processed.get('ocrRequiredReviewCount', 0) - processed.get('ocrReviewPendingCount', 0), 0)
    orphaned_decisions = False
    if previous_manifest_path is None and registered_pointer:
        try:
            log = existing_project_path(project_root, str(PurePosixPath(registered_pointer).parent / 'corrections.jsonl'))
            orphaned_decisions = bool(log.read_text(encoding='utf-8').strip())
        except FileNotFoundError:
            pass
    if orphaned_decisions or previously_resolved and (previous_manifest_path is None or len(previous_corrections) < previously_resolved):
        raise ValueError('Stored OCR review decisions are missing or lack valid metadata; preserve the canonical text and restore the review metadata before rerunning OCR.')
    # Previously published metadata and decisions remain immutable across reruns.
    # Raw page outputs can still be reused by their existing registered paths.
    if ocr_root.exists():
        # Keep reruns beside the runtime cache rather than nesting another
        # generation beneath its long signature. Windows Tesseract can return
        # success without output when the resulting absolute path is too long.
        ocr_root = ocr_root.parent / ('run-' + uuid.uuid4().hex)
        manifest_path = ocr_root / 'manifest.json'
    retained_decisions = {}

    manifest = {
        "schemaVersion": SCHEMA_VERSION,
        "processorVersion": PROCESSOR_VERSION,
        "sourcePath": relative_path,
        "sourceFingerprint": fingerprint,
        "sourceBinding": binding,
        "engineVersion": engine_version,
        "ocrRuntimeSignature": ocr_runtime_signature,
        "runtimeSignature": runtime_signature,
        "languages": languages,
        "languageData": language_data_provenance(tessdata, selected_languages),
        "recognitionMode": recognition_mode,
        "dpi": OCR_DPI,
        "createdAt": utc_now(),
        "reviewStatus": "processing",
        "previousManifestPath": relative_artifact(project_root, previous_manifest_path) if previous_manifest_path else None,
        "pages": [],
    }
    for page_number, selected_text in page_inputs:
        paths = page_paths(project_root, ocr_root, page_number)
        mode = "agent-vision" if page_number in vision_pages else ("selectable" if suffix == ".pdf" and selectable_is_usable(selected_text) else "ocr")
        old_page = previous.get(page_number)
        same_mode = old_page and old_page.get('mode') == mode
        old_raw_sha = None
        if same_mode and reusable_page_field(old_page, 'rawTextPath', project_root):
            old_raw_sha = file_fingerprint(existing_project_path(project_root, old_page['rawTextPath']))
        if reusable_previous_runtime and reusable_page(old_page, mode, project_root):
            page_record = dict(old_page)
        elif (reusable_previous_runtime and same_mode and mode in ('ocr', 'agent-vision') and old_raw_sha
                and (mode != 'ocr' or reusable_page_field(old_page, 'rawTsvPath', project_root))):
            # Recover only the rendered image; recognition output is still valid.
            if suffix == '.pdf':
                image = save_pdf_page(original, page_number - 1, paths['image'])
            else:
                image = image_inputs[page_number - 1]
                paths['image'].parent.mkdir(parents=True, exist_ok=True)
                image.save(paths['image'], format='PNG')
            rotation = old_page.get('rotationApplied', 0)
            if rotation:
                image.rotate(-rotation, expand=True).save(paths['image'], format='PNG')
            page_record = dict(old_page, imagePath=relative_artifact(project_root, paths['image']))
        elif mode == "selectable":
            paths["rawText"].parent.mkdir(parents=True, exist_ok=True)
            paths["rawText"].write_text(selected_text.strip() + "\n", encoding="utf-8")
            page_record = {
                "page": page_number, "mode": mode,
                "rawTextPath": relative_artifact(project_root, paths["rawText"]),
            }
        else:
            retained_image = same_mode and reusable_page_field(old_page, 'imagePath', project_root)
            if retained_image:
                from PIL import Image
                paths['image'] = existing_project_path(project_root, old_page['imagePath'])
                with Image.open(paths['image']) as stored:
                    image = stored.copy()
            elif suffix == ".pdf":
                image = save_pdf_page(original, page_number - 1, paths["image"])
            else:
                image = image_inputs[page_number - 1]
                paths["image"].parent.mkdir(parents=True, exist_ok=True)
                image.save(paths["image"], format="PNG")
            if mode == "agent-vision":
                paths["rawText"].parent.mkdir(parents=True, exist_ok=True)
                paths["rawText"].write_text(selected_text.strip() + "\n" if selected_text.strip() else "", encoding="utf-8")
                page_record = {
                    "page": page_number, "mode": mode, "rotationApplied": 0,
                    "imagePath": relative_artifact(project_root, paths["image"]),
                    "rawTextPath": relative_artifact(project_root, paths["rawText"]),
                }
            else:
                if retained_image:
                    rotation = old_page.get('rotationApplied', 0)
                else:
                    image, rotation = orient_image(project_root, image, paths["image"], command, tessdata)
                text, words = ocr_image(project_root, paths["image"], paths["rawBase"], command, tessdata, selected_languages)
                page_record = {
                    "page": page_number, "mode": mode, "rotationApplied": rotation,
                    "imagePath": relative_artifact(project_root, paths["image"]),
                    "rawTextPath": relative_artifact(project_root, paths["rawText"]),
                    "rawTsvPath": relative_artifact(project_root, paths["rawTsv"]),
                    "wordCount": len(words),
                }
        if page_number in native_baselines:
            page_record['nativeTextBaseline'] = native_baselines[page_number]
        page_record['artifactHashes'] = {field: file_fingerprint(existing_project_path(project_root, page_record[field]))
                                         for field in ('rawTextPath', 'rawTsvPath', 'imagePath') if page_record.get(field)}
        item_id = f"page-{page_number:04d}"
        decision = previous_corrections.get(item_id)
        if decision and same_mode:
            # A full corrected transcription belongs to the unchanged original,
            # not to disposable OCR/render files. Confirmation binds raw text.
            confirmed_sha = old_raw_sha or (old_page.get('artifactHashes') or {}).get('rawTextPath')
            if decision['status'] in ('corrected', 'unresolved') or confirmed_sha == page_record['artifactHashes']['rawTextPath']:
                retained_decisions[item_id] = decision
        manifest["pages"].append(page_record)
        write_json(manifest_path, manifest)

    if file_fingerprint(original) != fingerprint:
        raise RuntimeError("The source changed during OCR; retry the source.")
    corrections_path = ocr_root / "corrections.jsonl"
    corrections = retained_decisions
    corrections_path.parent.mkdir(parents=True, exist_ok=True)
    # Keep every ancestor's exact bytes: supersedes binds the JSON line, not a
    # reserialized object. Earlier generations remain untouched.
    retained_lines = [line for decision in corrections.values() for line in decision['_rawLines']]
    corrections_path.write_bytes(''.join(line if line.endswith('\n') else line + '\n' for line in retained_lines).encode('utf-8'))
    queue = build_review_queue(project_root, manifest, corrections)
    queue_path = ocr_root / "review-queue.json"
    write_json(queue_path, {"schemaVersion": 3, "sourcePath": relative_path, "sourceBinding": binding, "items": queue})
    ocr_page_count = sum(page["mode"] == "ocr" for page in manifest["pages"])
    routed_ocr_pages = [page for page in manifest["pages"] if page["mode"] == "ocr" and page.get("ocrReviewReasons")]
    reason_counts = {}
    for page in routed_ocr_pages:
        for reason in page["ocrReviewReasons"]:
            reason_counts[reason] = reason_counts.get(reason, 0) + 1
    routed_rate = (len(routed_ocr_pages) / ocr_page_count) if ocr_page_count else 0.0
    routing_diagnostic = "all-or-none" if ocr_page_count and (routed_rate == 0 or routed_rate > 0.4) else None
    manifest["ocrTriage"] = {
        "ocrPageCount": ocr_page_count,
        "routedPageCount": len(routed_ocr_pages),
        "routedRate": routed_rate,
        "reasonCounts": reason_counts,
        "diagnostic": routing_diagnostic,
    }
    manifest["reviewStatus"] = "required" if queue else "ready-to-complete"
    manifest["reviewItemCount"] = len(queue)
    write_json(manifest_path, manifest)
    (artifact_root / "OCR_REVIEW.md").write_text(review_markdown(relative_path, queue), encoding="utf-8")

    now = utc_now()
    existing = registry["sources"].get(relative_path, {})
    registry["sources"][relative_path] = {
        **existing,
        "format": "pdf" if suffix == ".pdf" else "image",
        "lastProcessed": existing.get("lastProcessed"),
        "ocrPending": {
            "sourceFingerprint": fingerprint,
            "engineVersion": engine_version,
            "runtimeSignature": runtime_signature,
            "languages": languages,
            "languageData": manifest["languageData"],
            "recognitionMode": manifest["recognitionMode"],
            "ocrPageCount": sum(page["mode"] == "ocr" for page in manifest["pages"]),
            "visionPageCount": sum(page["mode"] == "agent-vision" for page in manifest["pages"]),
            "reviewStatus": manifest["reviewStatus"],
            "reviewQueuePath": relative_artifact(project_root, queue_path),
            "correctionsPath": relative_artifact(project_root, corrections_path),
        },
        "lastAttempt": {"at": now, "outcome": "review-required" if queue else "review-ready"},
    }
    save_state(project_root, registry, {
        "at": now, "operation": "agent-vision-preparation" if recognition_mode == "agent-vision" else ("mixed-readable-text-preparation" if recognition_mode == "mixed" else "ocr-extraction"), "relativePath": relative_path,
        "outcome": registry["sources"][relative_path]["lastAttempt"]["outcome"],
        "ocrPageCount": registry["sources"][relative_path]["ocrPending"]["ocrPageCount"],
        "reviewItemCount": len(queue),
        "ocrRoutedPageCount": len(routed_ocr_pages),
        "ocrRoutedRate": routed_rate,
        "ocrReviewReasonCounts": reason_counts,
        "ocrRoutingDiagnostic": routing_diagnostic,
    })
    # Commit usable text independently of mandatory review. The same publisher
    # is used again after review; neither publication waives an open queue item.
    complete_review(project_root, relative_path, original, registry, publish_pending=True)
    label = "mixed OCR/agent-vision review" if recognition_mode == "mixed" else ("agent-vision transcription" if recognition_mode == "agent-vision" else "OCR review")
    print(f"Created {label} artifacts for {console_safe(relative_path)} ({len(queue)} review item(s)).")


def read_corrections(path):
    manifest = json.loads((path.parent / "manifest.json").read_text(encoding="utf-8"))
    modes = {}
    for page in manifest["pages"]:
        number = page.get("page")
        if not isinstance(number, int) or isinstance(number, bool) or number < 1 or page.get("mode") not in {"ocr", "agent-vision", "selectable"}:
            raise ValueError("Invalid OCR manifest page identity.")
        item_id = f"page-{number:04d}"
        if item_id in modes:
            raise ValueError("Duplicate OCR manifest page identity.")
        modes[item_id] = page["mode"]
    corrections = {}
    if not path.is_file():
        return corrections
    raw_lines = path.read_bytes().split(b'\n')
    for line_number, raw_line in enumerate(raw_lines, start=1):
        if line_number < len(raw_lines):
            raw_line += b'\n'
        line = raw_line.removesuffix(b'\n').removesuffix(b'\r').decode('utf-8')
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError as error:
            raise ValueError(f"Invalid corrections.jsonl line {line_number}.") from error
        if not isinstance(item, dict):
            raise ValueError(f"Invalid correction on line {line_number}.")
        if item.get('sourceBinding') != manifest.get('sourceBinding') or not manifest.get('sourceBinding'):
            raise ValueError('OCR correction belongs to a different source identity or content version.')
        item_id = item.get("itemId")
        status = item.get("status")
        origin = item.get("textOrigin", "original_verified")
        if origin not in ("original_verified", "user_supplied_unverified") or (origin == "user_supplied_unverified" and status != "corrected"):
            raise ValueError(f"OCR correction on line {line_number} has invalid text origin.")
        if not isinstance(item_id, str) or item_id not in modes or modes[item_id] == "selectable":
            raise ValueError(f"OCR review contains invalid or unknown page items on line {line_number}.")
        if status not in {"confirmed", "corrected", "unresolved"} or (status == "corrected" and not clean(item.get("reviewedText", ""))) or (status == "unresolved" and not clean(item.get("note", ""))):
            raise ValueError(f"Invalid correction content on line {line_number}.")
        previous = corrections.get(item_id)
        repair = previous and previous.get("status") == "confirmed" and modes[item_id] == "agent-vision" and item.get("replacesInvalidConfirmed") is True and status in {"corrected", "unresolved"}
        replacement = 'supersedes' in item
        if 'agentInitiated' in item and (item['agentInitiated'] is not True or status == 'confirmed' or not isinstance(item.get('note'), str) or not item['note'].strip()):
            raise ValueError('Invalid agent-initiated OCR correction.')
        if replacement and (not isinstance(item['supersedes'], str) or not re.fullmatch(r'[a-f0-9]{64}', item['supersedes']) or not previous or item['supersedes'] != previous['decisionHash'] or not isinstance(item.get('note'), str) or not item['note'].strip() or status == 'confirmed'):
            raise ValueError('Invalid OCR correction replacement chain.')
        if previous and (previous.get('textOrigin', 'original_verified') == 'user_supplied_unverified' or (not replacement and not (previous.get("status") == "unresolved" and status == "corrected") and not repair)):
            raise ValueError(f"Invalid or duplicate correction item on line {line_number}.")
        item['decisionHash'] = hashlib.sha256(line.encode('utf-8')).hexdigest()
        item['_rawLines'] = (previous['_rawLines'] if previous else []) + [raw_line.decode('utf-8')]
        corrections[item_id] = item
    return corrections


def append_page(lines, entries, source_path, page, text, kind, metadata=None):
    if lines:
        lines.append("")
    start = len(lines) + 1
    page_lines = text.strip().splitlines() or [""]
    lines.extend(page_lines)
    entry = {
        "sourcePath": source_path, "pageNumber": page,
        "sourceLocation": f"page[{page}]", "kind": kind,
        "parsedTextLineStart": start, "parsedTextLineEnd": len(lines),
    }
    if metadata:
        entry.update(metadata)
    entries.append(entry)


class OcrReviewIncomplete(ValueError):
    code = 'ocr_review_incomplete'


def complete_review(project_root, relative_path, original, registry, publish_pending=False):
    if registry['sources'].get(relative_path, {}).get('sourceSha256') != file_fingerprint(original):
        raise SourceRegistrationPending('Source is not registered at this content version; wait for local registration before review publication.')
    identifier = artifact_id(relative_path)
    artifact_root = project_root / ".editorlm" / "processed" / identifier
    manifest_path = registered_ocr_manifest(project_root, registry['sources'][relative_path])
    if manifest_path is None:
        raise ValueError('OCR review has not been prepared for this registered source.')
    ocr_root = manifest_path.parent
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    binding = source_content_binding(registry['sources'][relative_path])
    if manifest.get('sourceBinding') != binding:
        raise ValueError('OCR source identity or content version changed; prepare its review again.')
    if manifest.get("sourcePath") != relative_path or manifest.get("sourceFingerprint") != file_fingerprint(original):
        raise ValueError("OCR artifacts are stale because the source changed; rerun OCR.")
    queue_state = json.loads((ocr_root / "review-queue.json").read_text(encoding="utf-8"))
    if queue_state.get('sourceBinding') != binding:
        raise ValueError('OCR review queue belongs to a different source identity or content version.')
    queue = queue_state.get("items", [])
    corrections = read_corrections(ocr_root / "corrections.jsonl")
    required = {item["id"] for item in queue}
    missing = sorted(required - corrections.keys())
    if missing and not publish_pending:
        raise OcrReviewIncomplete(f"OCR review is incomplete; {len(missing)} decisions missing: {', '.join(missing[:20])}")

    page_modes = {f"page-{page['page']:04d}": page["mode"] for page in manifest["pages"]}
    unknown = sorted(corrections.keys() - page_modes.keys())
    if unknown:
        raise ValueError(f"OCR review contains unknown page items: {', '.join(unknown)}")
    for item_id, correction in corrections.items():
        status = correction.get("status")
        if status not in {"confirmed", "corrected", "unresolved"}:
            raise ValueError(f"OCR review item {item_id} has an invalid status.")
        if status == "corrected" and not clean(correction.get("reviewedText", "")):
            raise ValueError(f"OCR review item {item_id} needs complete reviewedText.")
        if status == "unresolved" and not clean(correction.get("note", "")):
            raise ValueError(f"OCR review item {item_id} needs an uncertainty note.")
        origin = correction.get("textOrigin", "original_verified")
        if origin not in {"original_verified", "user_supplied_unverified"} or (origin == "user_supplied_unverified" and status != "corrected"):
            raise ValueError(f"OCR review item {item_id} has invalid text origin.")
        page_mode = page_modes[item_id]
        if page_mode == "agent-vision" and status == "confirmed":
            raise ValueError(f"Agent-vision item {item_id} needs a complete corrected transcription or an unresolved note.")

    lines, entries, unresolved = [], [], 0
    for page in manifest["pages"]:
        raw_path = project_root / Path(*PurePosixPath(page["rawTextPath"]).parts)
        text = raw_path.read_text(encoding="utf-8", errors="replace")
        item_id = f"page-{page['page']:04d}"
        correction = corrections.get(item_id)
        if page["mode"] == "selectable":
            kind = "pdf-selectable"
        elif page["mode"] == "agent-vision":
            kind = "agent-vision-unreviewed"
            baseline = page.get('nativeTextBaseline')
            if baseline is not None:
                if (not isinstance(baseline, dict) or baseline.get('kind') != 'pdf-selectable'
                        or baseline.get('sha256') != hashlib.sha256(text.encode('utf-8')).hexdigest()):
                    raise ValueError('Selectable text baseline changed; preserve its provenance before publication.')
                kind = 'pdf-selectable'
        else:
            kind = "ocr-unreviewed"
        metadata = {}
        review_marker = None
        if correction:
            status = correction["status"]
            if status == "corrected":
                text = correction["reviewedText"]
                kind = "agent-vision-transcribed" if page["mode"] == "agent-vision" else "ocr-reviewed-corrected"
                review_marker = (
                    "[Visual review completed: page transcribed against the original.]"
                    if page["mode"] == "agent-vision"
                    else "[Visual OCR review completed: text corrected against the original page.]"
                )
            elif status == "confirmed":
                kind = "ocr-reviewed-confirmed"
                review_marker = "[Visual OCR review completed: OCR confirmed against the original page.]"
            else:
                unresolved += 1
                text = correction.get("reviewedText") or text
                text = text.rstrip() + f"\n[OCR uncertainty: {clean(correction['note'])}]\n"
                kind = "agent-vision-unresolved" if page["mode"] == "agent-vision" else "ocr-reviewed-unresolved"
                review_marker = (
                    f"[Visual review attempted: unresolved — {clean(correction['note'])}]"
                    if page["mode"] == "agent-vision"
                    else f"[Visual OCR review attempted: unresolved — {clean(correction['note'])}]"
                )
            metadata["ocrReviewItem"] = item_id
            metadata["visualReviewStatus"] = status
            metadata["textOrigin"] = correction.get("textOrigin", "original_verified")
            if correction.get('agentInitiated'):
                metadata['agentInitiated'] = True
            metadata['reviewDecisionHash'] = correction['decisionHash']
            if metadata["textOrigin"] == "user_supplied_unverified":
                kind = "user-supplied-transcription"
                metadata["visualReviewStatus"] = "user-supplied-unverified"
                review_marker = "[User-supplied text; not visually verified against the original.]"
        elif page["mode"] == "ocr" and not page.get("ocrReviewReasons") and item_id not in required:
            kind = "ocr-high-confidence"
        if not correction and item_id in required:
            metadata["ocrReviewItem"] = item_id
            metadata["visualReviewStatus"] = "pending"
            metadata["ocrReviewReasons"] = page.get("ocrReviewReasons", [])
        if review_marker:
            text = review_marker + "\n" + text.strip()
        if page.get("rawTsvPath"):
            metadata["ocrTsvPath"] = page["rawTsvPath"]
        append_page(lines, entries, relative_path, page["page"], text, kind, metadata)

    pdf_metadata = {}
    if original.suffix.lower() == '.pdf':
        from pdf_source import inventory_pdf, retain_pdf_appearance
        inventory = inventory_pdf(original)
        if inventory['sourceSha256'] != manifest['sourceFingerprint']:
            raise ValueError('Source changed during OCR review publication')
        pdf_metadata['pdfInventory'] = inventory
        previous = (registry['sources'].get(relative_path) or {}).get('lastProcessed') or {}
        if previous.get('pdfInventoryVersion') == 3 and previous.get('sourceSha256') == inventory['sourceSha256']:
            try:
                old_map_path = existing_project_path(project_root, previous['locationMapPath'])
                old_text_path = existing_project_path(project_root, previous['parsedTextPath'])
                if file_fingerprint(old_map_path) != previous.get('locationMapSha256') or file_fingerprint(old_text_path) != previous.get('canonicalTextSha256'):
                    raise ValueError('Retained PDF review artifacts changed')
                old_map = json.loads(old_map_path.read_text(encoding='utf-8'))
                if old_map.get('sourcePath') != relative_path or old_map.get('canonicalTextSha256') != previous['canonicalTextSha256']:
                    raise ValueError('Retained PDF review identity changed')
            except (FileNotFoundError, ValueError):
                # A scan-only PDF has no separate visual decisions to recover.
                # Reconstruct its text/map from the bound OCR page decisions.
                # Never silently discard independent-image/vector or submitted
                # alternative evidence when its supporting artifacts are gone.
                if (any(page['appearanceRequired'] or page['vectorReviewSuggested'] for page in inventory['pages'])
                        or registry['sources'][relative_path].get('coverageSubmissions')):
                    raise ValueError('Retained PDF visual evidence is unavailable; preserve existing artifacts and restore that evidence before completing OCR')
            else:
                pdf_metadata['pdfAppearanceReviews'] = retain_pdf_appearance(inventory, old_map,
                    old_text_path.read_text(encoding='utf-8'), lines, entries)
    canonical_text = "\n".join(lines) + "\n"
    generation_root = artifact_root / "generations" / uuid.uuid4().hex
    generation_root.mkdir(parents=True, exist_ok=True)
    parsed_path = generation_root / "parsed-text.txt"
    map_path = generation_root / "location-map.json"
    parsed_path.write_text(canonical_text, encoding="utf-8", newline="\n")
    write_json(map_path, {
        "schemaVersion": 4,
        **pdf_metadata,
        "pageCount": len(manifest["pages"]),
        "format": "pdf" if original.suffix.lower() == ".pdf" else "image",
        "sourcePath": relative_path,
        "parsedTextPath": relative_artifact(project_root, parsed_path),
        "ocrManifestPath": relative_artifact(project_root, ocr_root / "manifest.json"),
        "entries": entries,
    })
    # An empty review queue needs no agent publication step. This closes only
    # OCR obligations; page provenance and independent appearance gaps remain.
    no_review_required = publish_pending and not required and not unresolved
    manifest["reviewStatus"] = "complete" if no_review_required else (("required" if missing else "ready-to-complete") if publish_pending else ("complete-with-limitations" if unresolved else "complete"))
    if publish_pending:
        manifest.pop("reviewCompletedAt", None)
    else:
        manifest["reviewCompletedAt"] = utc_now()
    manifest["unresolvedCount"] = unresolved

    stats = original.stat()
    now = utc_now()
    pending = (registry["sources"].get(relative_path) or {}).get("ocrPending")
    outcome = ("review-required" if missing else "review-ready") if publish_pending and not no_review_required else "processed"
    next_record = {
        **registry['sources'][relative_path],
        "format": "pdf" if original.suffix.lower() == ".pdf" else "image",
        "lastProcessed": {
            "sourceSha256": manifest["sourceFingerprint"],
            "sourceModifiedAtMs": stats.st_mtime_ns / 1_000_000,
            "sourceSizeBytes": stats.st_size,
            "processedAt": now,
            "processorVersion": PROCESSOR_VERSION,
            "kind": (
                "pdf-agent-vision-reviewed" if original.suffix.lower() == ".pdf" else "image-agent-vision-reviewed"
            ) if manifest.get("recognitionMode") == "agent-vision" else ((
                "pdf-mixed-readable-text-reviewed" if original.suffix.lower() == ".pdf" else "image-mixed-readable-text-reviewed"
            ) if manifest.get("recognitionMode") == "mixed" else (
                "pdf-ocr-reviewed" if original.suffix.lower() == ".pdf" else "image-ocr-reviewed"
            )),
            "characterCount": len(canonical_text),
            "lineCount": len(canonical_text.splitlines()),
            "estimatedTokenCount": max(1, (len(canonical_text) + 3) // 4),
            "structuralUnitCount": len(entries),
            "parsedTextPath": relative_artifact(project_root, parsed_path),
            "locationMapPath": relative_artifact(project_root, map_path),
            "ocrManifestPath": relative_artifact(project_root, ocr_root / "manifest.json"),
            "ocrEngineVersion": manifest["engineVersion"],
            "ocrRuntimeSignature": manifest["runtimeSignature"],
            "ocrLanguages": manifest["languages"],
            "ocrLanguageData": manifest.get("languageData", []),
            "ocrPageCount": sum(page["mode"] == "ocr" for page in manifest["pages"]),
            "visionPageCount": sum(page["mode"] == "agent-vision" for page in manifest["pages"]),
            "recognitionMode": manifest.get("recognitionMode", "local-ocr"),
            "ocrReviewStatus": manifest["reviewStatus"],
            "ocrReviewPendingCount": len(missing),
            "ocrRecordedDecisionCount": len(corrections),
            "ocrRequiredReviewCount": len(required),
            "ocrUnresolvedCount": unresolved,
        },
        "lastAttempt": {"at": now, "outcome": outcome},
    }
    if publish_pending:
        next_record["lastProcessed"]["kind"] = (
            "pdf" if original.suffix.lower() == ".pdf" else "image"
        ) + "-" + manifest.get("recognitionMode", "local-ocr") + "-unreviewed"
        next_record["ocrPending"] = {
            **(pending or {}), "sourceFingerprint": manifest["sourceFingerprint"],
            "reviewStatus": manifest["reviewStatus"],
            "reviewQueuePath": relative_artifact(project_root, ocr_root / "review-queue.json"),
            "correctionsPath": relative_artifact(project_root, ocr_root / "corrections.jsonl"),
        }
    publication_registry = {**registry, "sources": {**registry["sources"], relative_path: next_record}}
    save_state(project_root, publication_registry, {
        "at": now, "operation": "ocr-canonical-publication" if publish_pending else "ocr-review-completion", "relativePath": relative_path,
        "outcome": outcome, "unresolvedCount": unresolved,
    })
    # The caller's failure handler must see only the last committed generation,
    # never a candidate that the registry rejected.
    registry["sources"][relative_path] = publication_registry["sources"][relative_path]
    # Do not announce completed review in the manifest before the registry
    # commit succeeds. A rejected publication retains the previous committed text.
    write_json(ocr_root / "manifest.json", manifest)
    (artifact_root / "OCR_REVIEW.md").write_text(review_markdown(relative_path, queue, not publish_pending, unresolved, corrections), encoding="utf-8")
    print(f"{'Published unreviewed OCR text' if publish_pending else 'Completed OCR review'} for {console_safe(relative_path)}.")


def main():
    parser = argparse.ArgumentParser(description="Prepare readable text for one approved EditorLM PDF or image source.")
    parser.add_argument("--project-root", default=".")
    parser.add_argument("--source", required=True)
    parser.add_argument("--languages", default=DEFAULT_LANGUAGES, help="Captured source-specific OCR language codes; never changes project defaults.")
    parser.add_argument("--complete-review", action="store_true")
    parser.add_argument("--agent-vision", action="store_true", help="Render non-selectable pages for Codex visual transcription without running Tesseract.")
    parser.add_argument("--agent-vision-pages", help="Comma-separated 1-based pages or ranges to route through agent vision; other non-selectable pages use local OCR.")
    args = parser.parse_args()
    codes = args.languages.split("+")
    if not 1 <= len(codes) <= 12 or len(set(codes)) != len(codes) or any(not re.fullmatch(r"[a-z]{3}(?:_[a-z]{3,8})?", code) for code in codes):
        raise SystemExit("ocr_languages_invalid")
    project_root = Path(args.project_root).resolve()
    relative_path = source_path(project_root, args.source)
    original = existing_project_path(project_root, relative_path)
    try:
        original.relative_to((project_root / "sources").resolve())
    except ValueError as error:
        raise SystemExit("--source must resolve inside sources/.") from error
    if not original.is_file():
        raise SystemExit(f"Source does not exist: {relative_path}")
    lock_root = project_root / ".editorlm" / "ocr-review-locks" / hashlib.sha256(relative_path.encode("utf-8")).hexdigest()
    with registry_lock(lock_root):
        registry = read_registry(project_root / ".editorlm" / "state" / "source-registry.json")
        try:
            if args.complete_review:
                complete_review(project_root, relative_path, original, registry)
            else:
                if args.agent_vision and args.agent_vision_pages:
                    raise ValueError("Use either --agent-vision or --agent-vision-pages, not both.")
                process_ocr(project_root, relative_path, original, registry, args.agent_vision, parse_page_selection(args.agent_vision_pages), "+".join(sorted(codes)))
        except (SourceRegistrationPending, OcrReviewIncomplete) as error:
            # No operation started: preserve the registered version and prior
            # attempts. In particular, do not create an identity-less record.
            raise SystemExit(f"EDITORLM_DIAGNOSTIC {error.code}\n{error}") from None
        except Exception as error:
            now = utc_now()
            existing = registry["sources"].get(relative_path, {})
            registry["sources"][relative_path] = {
                **existing,
                "format": "pdf" if original.suffix.lower() == ".pdf" else "image",
                "lastAttempt": {"at": now, "outcome": "failed", "error": str(error),
                    **({'errorCode': error.code} if isinstance(error, SourceReviewRouteConflict) else {})},
            }
            save_state(project_root, registry, {
                "at": now, "operation": "ocr-review-completion" if args.complete_review else ("agent-vision-preparation" if args.agent_vision else ("mixed-readable-text-preparation" if args.agent_vision_pages else "ocr-extraction")),
                "relativePath": relative_path, "outcome": "failed", "error": str(error),
            })
            if isinstance(error, SourceReviewRouteConflict):
                raise SystemExit(f"EDITORLM_DIAGNOSTIC {error.code}\n{error}") from None
            raise SystemExit(f"EditorLM OCR failed: {error}") from error



if __name__ == "__main__":
    main()
