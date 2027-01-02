#!/usr/bin/env python
"""EditorLM readable-text pipeline for one approved PDF or image source."""

from registry_state import save_registry_state, registry_lock, read_registry_file
from source_state import source_content_binding
import argparse
import image_ocr
import azure_ocr
from azure_ocr_layout import is_content_token
import image_rendering
from ocr_review_evidence import valid_recipe, page_canvases, prepare_recipe
from image_rendering import render_pdf_page, ImageRenderError
import hashlib
import json
import os
import platform
import re
import subprocess
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from project_layout import artifact_id, require_evidence_source, existing_project_path, local_io_root
from runtime_guard import verify_managed_runtime

verify_managed_runtime()


SCHEMA_VERSION = 2
PROCESSOR_VERSION = 11
OCR_DPI = 300
DEFAULT_LANGUAGES = "eng+heb"
LOW_CONFIDENCE = 70.0
REVIEW_POLICY_VERSION = 'legacy-text-quality-handwriting-v2'
REUSABLE_OCR_PROCESSOR_VERSIONS = {4, 5, 6, 7, 8, 9, 10, PROCESSOR_VERSION}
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
    return image_ocr._invoke_tesseract(command, tessdata, arguments, cwd)


def run_tesseract(command, tessdata, arguments, cwd=None):
    try:
        return image_ocr.run_tesseract(command, tessdata, arguments, cwd, invoke=_invoke_tesseract)
    except image_ocr.ImageOcrError as error:
        raise RuntimeError(str(error)) from error


relative_tesseract_path = image_ocr.relative_tesseract_path
parse_tsv = image_ocr.parse_tsv


def orient_image(project_root, image, image_path, command, tessdata):
    return image_ocr.orient_image(project_root, image, image_path, command, tessdata, run=run_tesseract)


def ocr_image(project_root, image_path, raw_base, command, tessdata, languages=DEFAULT_LANGUAGES):
    try:
        return image_ocr.ocr_image(project_root, image_path, raw_base, command, tessdata, languages, run=run_tesseract)
    except image_ocr.ImageOcrError as error:
        raise RuntimeError(str(error)) from error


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
    if normalized and readable_ratio(normalized) < 0.75:
        reasons.append("character-noise")
    if content_count and len(low) * 5 > content_count:
        reasons.append("low-confidence-rate")
    return reasons


def selectable_text(page):
    """Compatibility entry for single-page diagnostics. Batch readers share a document."""
    from pdf_text import PdfTextExtractor
    with PdfTextExtractor(page.pdf) as extractor:
        return extractor.page(page.page_number + 1)[0]


def readable_ratio(normalized):
    """Recognize accents and vocalization only while attached to a letter."""
    import unicodedata
    readable = 0
    attached = False
    marks = set()
    for character in normalized:
        if unicodedata.category(character) == 'Mn':
            if attached and character not in marks and len(marks) < 4:
                readable += 1
                marks.add(character)
            continue
        marks.clear()
        attached = character.isalpha() and character != '\u0640'
        readable += attached or character.isdecimal() or character.isspace() or character in ".,;:!?()[]{}'\"-/¿¡«»،؛؟٪٫٬"
    return readable / len(normalized) if normalized else 0


def selectable_is_usable(text):
    normalized = clean(text)
    return len(normalized) >= 40 and readable_ratio(normalized) >= 0.75


def save_pdf_page(pdf_path, page_index, output_path):
    try:
        image = render_pdf_page(pdf_path, page_index, OCR_DPI)
    except ImageRenderError as error:
        raise RuntimeError(str(error)) from error
    output_path.parent.mkdir(parents=True, exist_ok=True)
    image.save(output_path, format="PNG")
    return image


def image_frames(path):
    try:
        return image_rendering.image_frames(path)
    except ImageRenderError as error:
        raise RuntimeError(str(error)) from error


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


def reusable_page(previous, expected_mode, project_root, include_image=True, binding=None):
    if not previous or previous.get("mode") != expected_mode:
        return False
    deferred = previous.get('reviewImage')
    if deferred is not None and (previous.get('imagePath') or not valid_recipe(deferred, binding, previous.get('page'), previous.get('rotationApplied'))):
        return False
    fields = ['rawTextPath'] + ([] if expected_mode == 'selectable' or not include_image or deferred is not None else ['imagePath'])
    if expected_mode == 'ocr':
        fields += ['rawAzurePath', 'rawLayoutPath'] if previous.get('provider') == 'azure-document-intelligence' else ['rawTsvPath']
    return all(reusable_page_field(previous, field, project_root) for field in fields)


def unchanged_deferred_publication(project_root, record, manifest_path, manifest, binding, modes, runtime_signature, prepared_inventory,
                                   *, native_review=False):
    """Reuse the same bound queue. A new review decision is not a new publication."""
    from source_coverage import obsolete_ocr_text_hold
    processed = record.get('lastProcessed') or {}
    if any(obsolete_ocr_text_hold(domain, processed.get('ocrReviewStatus'))
           for domain in (processed.get('coverage') or {}).get('domains', [])):
        return False
    if (not manifest_path or manifest.get('runtimeSignature') != runtime_signature
            or not (native_review or any(p.get('reviewImage') for p in manifest.get('pages', [])))):
        return False
    pages = manifest.get('pages', [])
    if any(p.get('provider') == 'azure-document-intelligence' and p.get('ocrReviewPolicyVersion') != REVIEW_POLICY_VERSION for p in pages):
        return False
    if {p['page']: p['mode'] for p in pages} != modes or not all(reusable_page(p, p['mode'], project_root, binding=binding) for p in pages):
        return False
    processed = record.get('lastProcessed') or {}
    proof = manifest.get('publishedArtifacts') or {}
    if processed.get('ocrManifestPath') != relative_artifact(project_root, manifest_path):
        return False
    try:
        for field, hash_field in [('parsedTextPath', 'canonicalTextSha256'), ('locationMapPath', 'locationMapSha256')]:
            if not proof.get(hash_field) or proof[hash_field] != processed.get(hash_field): return False
            if file_fingerprint(existing_project_path(project_root, processed[field])) != proof[hash_field]: return False
        for name, key in [('corrections.jsonl', 'correctionsSha256'), ('review-queue.json', 'queueSha256')]:
            digest = file_fingerprint(manifest_path.parent/name)
            # The preflight checked the full decision chain. New decisions
            # must stay pending until complete_review on a repeated request.
            if digest != proof.get(key) and not (native_review and name == 'corrections.jsonl'):
                return False
        if prepared_inventory is not None:
            location = json.loads(existing_project_path(project_root, processed['locationMapPath']).read_text(encoding='utf-8'))
            if location.get('pdfInventory') != prepared_inventory: return False
        return True
    except (OSError, ValueError, KeyError):
        return False


def correction_resolves_page(correction, mode):
    if not correction:
        return False
    status = correction.get("status")
    return status in {"corrected", "unresolved"} or (status == "confirmed" and mode == "ocr")


def build_review_queue(project_root, manifest, corrections):
    queue = []
    review_pages = [page for page in manifest["pages"] if page["mode"] in {"ocr", "agent-vision"}]
    qualities = {}
    azure_text = {}
    handwriting = {}
    saved_handwriting = None
    for page in review_pages:
        if page["mode"] != "ocr":
            continue
        if page.get("provider") == "azure-document-intelligence":
            layout = json.loads(existing_project_path(project_root, page["rawLayoutPath"]).read_text(encoding="utf-8"))
            quality, low = layout["quality"], layout["lowConfidenceRegions"]
            handwriting[page['page']] = layout.get('handwritingQuality')
            if page.get('rawAzurePath'):
                raw = json.loads(existing_project_path(project_root, page['rawAzurePath']).read_text(encoding='utf-8'))
                # Preserve the former Tesseract content-token denominator and
                # strict 20%/70% test. Layout labels are not recognized content.
                words = [dict(text=w['content'], confidence=w['confidence']*100) for w in raw['words']]
                quality, _ = page_quality(words)
                low = [region for region in low if is_content_token(region['text'])]
                azure_text[page['page']] = '\n'.join(line['content'] for line in raw['lines'])
                if handwriting[page['page']] is None:
                    if saved_handwriting is None:
                        saved_handwriting = azure_ocr.saved_handwriting_pages(project_root, manifest.get('sourceBinding'))
                    saved = saved_handwriting.get(page['page'])
                    if saved and saved[0] == raw:
                        handwriting[page['page']] = saved[1]
        else:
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
            reasons = text_anomalies(azure_text.get(page['page'], text), quality, low)
            if page.get("provider") == "azure-document-intelligence":
                page['ocrReviewPolicyVersion'] = REVIEW_POLICY_VERSION
                # Owner-approved legacy triage: structural/provider diagnostics
                # remain in the saved layout but do not expand the initial queue.
                # Independent images and explicitly requested vision are separate.
                reasons = ['azure-low-confidence' if r == 'low-confidence-rate' else r for r in reasons]
                handwritten = handwriting.get(page['page'])
                if handwritten is not None:
                    quality = dict(quality, handwriting=handwritten)
                    if handwritten.get('reviewRequired'):
                        reasons.append('azure-handwriting-low-confidence')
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
                **({'imagePath': page['imagePath']} if page.get('imagePath') else {'reviewImage': page['reviewImage']}),
                "viewRequest": dict(source=manifest['sourcePath'], page=page['page'], mode='review',
                                    source_sha256=manifest['sourceFingerprint'], rotation=page.get('rotationApplied', 0)),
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
        lines.extend([f"- {item['id']} — {', '.join(item['reasons'])}; view {json.dumps(item['viewRequest'], ensure_ascii=False)}; raw text {item['rawTextPath']}"])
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


def registered_pages(project_root, relative_path, record, page_count):
    """Validate the manifest before using any decision, route or saved text."""
    pending, published = record.get('ocrPending') or {}, record.get('lastProcessed') or {}
    if not (pending.get('reviewQueuePath') or published.get('ocrManifestPath')):
        return None, {}
    try:
        path = registered_ocr_manifest(project_root, record)
        if path is None:
            raise ValueError('missing manifest')
        manifest = json.loads(path.read_text(encoding='utf-8'))
        if (not isinstance(manifest, dict) or manifest.get('sourceBinding') != source_content_binding(record)
                or manifest.get('sourceFingerprint') != record['sourceSha256']
                or manifest.get('sourcePath') != relative_path or manifest.get('processorVersion') not in REUSABLE_OCR_PROCESSOR_VERSIONS):
            raise ValueError('invalid manifest identity')
        pages = manifest['pages']
        if (not isinstance(pages, list) or len(pages) != page_count
                or any(not isinstance(p, dict) or type(p.get('page')) is not int or p['page'] != i
                       or p.get('mode') not in ('ocr', 'selectable', 'agent-vision') for i, p in enumerate(pages, 1))):
            raise ValueError('invalid page inventory')
        return path, {p['page']: p for p in pages}
    except (OSError, ValueError, TypeError, KeyError) as error:
        raise SourceReviewRouteConflict('Stored OCR review decisions are missing or lack valid metadata; restore the review metadata before rerunning OCR.') from error


def pdf_inputs(project_root, relative_path, record, reader, previous, inventory):
    """Make the native-vs-image decision once. Previously bound text wins."""
    from pdf_text import PdfTextExtractor, SavedPdfText
    saved, inputs, native, methods, origins = None, [], set(), {}, {}
    published = record.get('lastProcessed') or {}
    try:
        if published.get('canonicalTextSha256') and (not previous or any(
                p['mode'] == 'selectable' or p.get('nativeTextBaseline') for p in previous.values())):
            saved = SavedPdfText(project_root, relative_path, record)
            if saved.count != len(reader.pages):
                raise ValueError('PDF page count changed')
        with PdfTextExtractor(reader) as extractor:
            for n in range(1, len(reader.pages) + 1):
                page = previous.get(n)
                method, value = None, ''
                if page is not None:
                    if page['mode'] == 'selectable' or 'nativeTextBaseline' in page:
                        raw = existing_project_path(project_root, page['rawTextPath'])
                        if (page.get('artifactHashes') or {}).get('rawTextPath') != file_fingerprint(raw):
                            raise ValueError('Saved native text hash differs')
                        value = raw.read_text(encoding='utf-8').strip()
                        if (saved and (page['mode'] == 'selectable' or saved.pages.get(n, {}).get('kind') == 'pdf-selectable')
                                and saved.page(n, 'pdf-selectable') != value):
                            raise ValueError('Native text differs from canonical page')
                        method = page.get('pdfTextExtraction')
                        native.add(n)
                        origins[n] = (page.get('nativeTextBaseline') or {}).get('origin', page.get('nativeTextOrigin', 'pdf-selectable'))
                    # A saved OCR or vision route cannot silently become native.
                elif saved and n in saved.pages:
                    value = saved.page(n, 'pdf-page')
                    method = saved.pages[n].get('pdfTextExtraction')
                    native.add(n)
                    origins[n] = 'pdf-page'
                else:
                    value, method = extractor.page(n)
                    if selectable_is_usable(value):
                        native.add(n)
                    elif method and method['method'] == 'no-contents' and inventory:
                        item = inventory['pages'][n-1]
                        if (item['pageNumber'] == n and item['scanStatus'] == 'complete'
                                and not item['appearanceRequired'] and not item.get('imageCount')
                                and not item.get('operationsSeen') and not reader.pages[n-1].get('/Annots')
                                and not any(g.get('pageNumber') == n for g in inventory.get('gaps', []))):
                            native.add(n)
                inputs.append((n, value))
                if method and n in native:
                    methods[n] = method
    except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError) as error:
        if not (previous or published.get('canonicalTextSha256')):
            raise
        raise SourceReviewRouteConflict('Stored PDF page evidence differs from its publication. Restore the saved text and review records before retrying.') from error
    return inputs, native, methods, origins, saved


def preflight_review_routes(project_root, relative_path, record, page_inputs, vision_pages, explicit_pages,
                            *, registered=None, native=None, origins=None, saved=None):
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
    path, previous = registered if registered is not None else registered_pages(project_root, relative_path, record, len(page_inputs))
    if native is None:
        native = {n for n, t in page_inputs if selectable_is_usable(t)}
    decisions, queued = {}, set()
    if pointer:
        try:
            decisions = read_corrections(path.parent / 'corrections.jsonl')
            try:
                queue = json.loads((path.parent / 'review-queue.json').read_text(encoding='utf-8'))
            except FileNotFoundError:
                # A same-mode recovery can rebuild this derived queue from the
                # bound manifest and decisions. It cannot authorize a route change.
                if any(previous[n]['mode'] != ('agent-vision' if n in vision_pages else 'selectable' if n in native else 'ocr') for n, t in page_inputs):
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
        if saved:
            return saved.page(number, expected_kind)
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
        mode = 'agent-vision' if number in vision_pages else 'selectable' if number in native else 'ocr'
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
        if mode == 'agent-vision' and number in native and number in explicit_pages:
            try:
                if item_id in decisions: raise ValueError('protected decision')
                if has_canonical and clean(canonical_page(number)) != clean(selected):
                    raise ValueError('canonical page differs from selectable baseline')
                if old and not has_canonical: raise ValueError('missing canonical baseline')
                native_baselines[number] = {'kind': 'pdf-selectable', 'origin': (origins or {}).get(number, 'pdf-selectable'),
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


def published_native_decisions(saved, baselines, decisions):
    """Queue preparation preserves submitted edits without publishing them."""
    if not saved or not baselines or not decisions:
        return decisions
    published = dict(decisions)
    for number in baselines:
        item = f'page-{number:04d}'
        decision = decisions.get(item)
        digest = saved.pages.get(number, {}).get('reviewDecisionHash')
        if not decision or decision['decisionHash'] == digest:
            continue
        if not digest:
            del published[item]
            continue
        # A replacement can still be pending. Keep the last published member
        # of the already validated chain, not the new or the raw wording.
        for line in decision['_rawLines']:
            if hashlib.sha256(line.rstrip('\r\n').encode('utf-8')).hexdigest() == digest:
                published[item] = dict(json.loads(line), decisionHash=digest)
                break
        else:
            raise SourceReviewRouteConflict('The published native page decision is missing from its review history.')
    return published


def process_ocr(project_root, relative_path, original, registry, agent_vision=False, agent_vision_pages=None, selected_languages=DEFAULT_LANGUAGES, prepared_inventory=None, restart_document=False):
    if registry['sources'].get(relative_path, {}).get('sourceSha256') != file_fingerprint(original):
        raise SourceRegistrationPending('Source is not registered at this content version; wait for local registration before OCR.')
    suffix = original.suffix.lower()
    record = registry['sources'][relative_path]
    restart = None
    if restart_document:
        from registry_state import require_document_restart
        if agent_vision or agent_vision_pages:
            raise ValueError('Reprocessing cannot include review decisions.')
        restart = require_document_restart(project_root, relative_path, record, 'ocr')
        # Only this run ignores the previous extraction and its route choices.
        record = {k: v for k, v in record.items() if k not in ('lastProcessed', 'ocrPending')}
    native, methods, origins, saved = set(), {}, {}, None
    if suffix == ".pdf":
        from pdf_reader import read_pdf
        reader, _ = read_pdf(original)
        registered = registered_pages(project_root, relative_path, record, len(reader.pages))
        from pdf_text import no_contents
        if restart and prepared_inventory is None:
            from pdf_inventory import bounded_inventory_pdf
            prepared_inventory = bounded_inventory_pdf(original)
        if prepared_inventory is None and any(no_contents(page) for page in reader.pages):
            from pdf_inventory import prepare_inventory
            prepared_inventory = prepare_inventory(project_root, relative_path, original, registry)
        page_inputs, native, methods, origins, saved = pdf_inputs(
            project_root, relative_path, record, reader, registered[1], prepared_inventory)
        image_inputs = None
    else:
        frames = image_frames(original)
        page_inputs = [(number, "") for number in range(1, len(frames) + 1)]
        registered = registered_pages(project_root, relative_path, record, len(frames))
        image_inputs = frames

    requested_vision_pages = set(range(1, len(page_inputs) + 1)) if agent_vision else set(agent_vision_pages or set())
    invalid_pages = sorted(requested_vision_pages - set(range(1, len(page_inputs) + 1)))
    if invalid_pages:
        raise ValueError(f"Agent-vision page selection is outside the source: {invalid_pages}")
    non_selectable_pages = {number for number, _ in page_inputs} - native
    # Explicit page selection also covers selectable text that needs visual checking.
    # Whole-source vision mode still preserves usable selectable pages by default.
    vision_pages = requested_vision_pages if agent_vision_pages else requested_vision_pages & non_selectable_pages
    # Retain other already bound native review pages when one page is requested.
    vision_pages = vision_pages | {n for n, page in registered[1].items() if page.get('nativeTextBaseline') and page['mode'] == 'agent-vision'}
    ocr_pages = non_selectable_pages - vision_pages
    native_baselines = preflight_review_routes(project_root, relative_path, record,
        page_inputs, vision_pages, set(agent_vision_pages or set()),
        registered=registered, native=native, origins=origins, saved=saved)
    if ocr_pages:
        command, tessdata = None, None
        ocr_engine_version = "Azure Document Intelligence prebuilt-read 2024-11-30"
        ocr_runtime_signature = azure_ocr.SIGNATURE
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
        recognition_mode = "azure-ocr"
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
    registered_manifest = registered[0]
    published = record.get('lastProcessed') or {}
    pending = record.get('ocrPending') or {}
    registered_pointer = pending.get('reviewQueuePath') or published.get('ocrManifestPath')
    # A vanished current manifest is not permission to fall back to an older
    # cache's review decisions. Unreviewed input may be recognized afresh.
    candidates = [] if restart else [registered_manifest] if registered_pointer else [manifest_path]
    candidates = [value for value in candidates if value is not None]
    previous_manifest_path = None
    reusable_previous_runtime = False
    for candidate_path in candidates:
        try:
            candidate = json.loads(candidate_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            continue
        # Valid unchanged pages are retained irrespective of engine availability.
        # Changing the engine does not invalidate reviewed evidence.
        reusable_ocr_runtime = str(candidate.get('languages', '')).split(';', 1)[0] == selected_languages
        if (candidate.get("sourceBinding") == binding and candidate.get("sourceFingerprint") == fingerprint
                and candidate.get("processorVersion") in REUSABLE_OCR_PROCESSOR_VERSIONS):
            previous = {page["page"]: page for page in candidate.get("pages", [])}
            previous_corrections = read_corrections(candidate_path.parent / 'corrections.jsonl')
            previous_manifest_path = candidate_path
            reusable_previous_runtime = reusable_ocr_runtime
            break
    processed = published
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
    modes = {n: 'agent-vision' if n in vision_pages else 'ocr' if n in ocr_pages else 'selectable' for n, _ in page_inputs}
    native_review = bool(saved and agent_vision_pages and requested_vision_pages <= native_baselines.keys())
    if previous_manifest_path and (reusable_previous_runtime or (native_review and not ocr_pages)) and unchanged_deferred_publication(
            project_root, record, previous_manifest_path, candidate, binding, modes, runtime_signature,
            prepared_inventory, native_review=native_review):
        if file_fingerprint(original) != fingerprint:
            raise RuntimeError("The source changed during OCR; retry the source.")
        if os.environ.get('EDITORLM_SOURCE_OPERATION'):
            save_state(project_root, registry, dict(at=utc_now(), operation='ocr-reuse', relativePath=relative_path, outcome='reused'))
        print(f"Reused current OCR publication for {console_safe(relative_path)}.")
        return
    needed = {n for n in ocr_pages if not (reusable_previous_runtime and reusable_page(previous.get(n), "ocr", project_root, include_image=False, binding=binding))}
    azure_results = azure_ocr.prepare(project_root, original, binding, needed, image_inputs, selected_languages,
                                     **({'restart': restart} if restart else {})) if needed else {}
    deferred_pages = {n for n in needed if not azure_results[n][1].get('preparedImagePath')
                      and not (previous.get(n, {}).get('mode') == 'ocr' and reusable_page_field(previous[n], 'imagePath', project_root))}
    canvases = page_canvases(original, deferred_pages, image_inputs) if deferred_pages else {}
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
        "languageData": [],
        "languageSelection": azure_ocr.language_selection(selected_languages) if needed else None,
        "recognitionMode": recognition_mode,
        "dpi": OCR_DPI,
        "createdAt": utc_now(),
        "reviewStatus": "processing",
        "previousManifestPath": relative_artifact(project_root, previous_manifest_path) if previous_manifest_path else None,
        "pages": [],
    }
    for page_number, selected_text in page_inputs:
        paths = page_paths(project_root, ocr_root, page_number)
        mode = modes[page_number]
        old_page = previous.get(page_number)
        same_mode = old_page and old_page.get('mode') == mode
        old_raw_sha = None
        if same_mode and reusable_page_field(old_page, 'rawTextPath', project_root):
            old_raw_sha = file_fingerprint(existing_project_path(project_root, old_page['rawTextPath']))
        can_reuse = reusable_previous_runtime or mode in ("selectable", "agent-vision")
        if can_reuse and reusable_page(old_page, mode, project_root, binding=binding):
            page_record = dict(old_page)
        elif (can_reuse and same_mode and mode in ('ocr', 'agent-vision') and old_raw_sha
                and reusable_page(old_page, mode, project_root, include_image=False, binding=binding)):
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
        elif mode == "ocr" and page_number in deferred_pages:
            recipe = prepare_recipe(azure_results[page_number][1], binding, page_number, canvases[page_number])
            raw_azure, raw_layout, structure = azure_ocr.publish_page(paths["rawBase"], azure_results[page_number])
            page_record = dict(page=page_number, mode=mode, rotationApplied=recipe['rotationApplied'], reviewImage=recipe,
                provider='azure-document-intelligence', apiVersion=azure_ocr.API_VERSION, modelId=azure_ocr.MODEL,
                reconstructionVersion=structure['reconstructionVersion'], rawTextPath=relative_artifact(project_root, paths['rawText']),
                rawAzurePath=relative_artifact(project_root, raw_azure), rawLayoutPath=relative_artifact(project_root, raw_layout),
                wordCount=structure['quality']['contentTokenCount'])
        else:
            retained_image = same_mode and reusable_page_field(old_page, 'imagePath', project_root)
            if retained_image:
                from PIL import Image
                with Image.open(existing_project_path(project_root, old_page['imagePath'])) as stored:
                    image = stored.copy()
                if mode == 'ocr' and old_page.get('rotationApplied'):
                    image = image.rotate(old_page['rotationApplied'], expand=True)
                paths['image'].parent.mkdir(parents=True, exist_ok=True)
                image.save(paths['image'], format='PNG')
            elif suffix == ".pdf":
                cached = azure_results.get(page_number, ({}, {}))[1].get('preparedImagePath')
                if cached:
                    # Prepared pixels are already the exact Azure canvas. Keep
                    # the PNG bytes unless orientation actually changes them.
                    image = None
                    rotation = azure_ocr.publish_review_image(
                        existing_project_path(project_root, cached), paths['image'], azure_results[page_number][1])
                else:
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
                if image is not None:
                    oriented, rotation = azure_ocr.orient_review_image(image, azure_results[page_number][1])
                    if rotation:
                        oriented.save(paths['image'], format='PNG')
                        oriented.close()
                    image.close()
                raw_azure, raw_layout, structure = azure_ocr.publish_page(paths["rawBase"], azure_results[page_number])
                page_record = {
                    "page": page_number, "mode": mode, "rotationApplied": rotation,
                    "provider": "azure-document-intelligence", "apiVersion": azure_ocr.API_VERSION,
                    "modelId": azure_ocr.MODEL, "reconstructionVersion": structure["reconstructionVersion"],
                    "imagePath": relative_artifact(project_root, paths["image"]),
                    "rawTextPath": relative_artifact(project_root, paths["rawText"]),
                    "rawAzurePath": relative_artifact(project_root, raw_azure),
                    "rawLayoutPath": relative_artifact(project_root, raw_layout),
                    "wordCount": structure["quality"]["contentTokenCount"],
                }
        if page_number in methods:
            page_record['pdfTextExtraction'] = methods[page_number]
        if mode == 'selectable' and origins.get(page_number) == 'pdf-page':
            page_record['nativeTextOrigin'] = 'pdf-page'
        if page_number in native_baselines:
            page_record['nativeTextBaseline'] = native_baselines[page_number]
        page_record['artifactHashes'] = {field: file_fingerprint(existing_project_path(project_root, page_record[field]))
                                         for field in ('rawTextPath', 'rawTsvPath', 'rawAzurePath', 'rawLayoutPath', 'imagePath') if page_record.get(field)}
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
    published_decisions = published_native_decisions(saved, native_baselines, corrections)
    queue = build_review_queue(project_root, manifest, published_decisions)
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
    if not restart:
        (artifact_root / "OCR_REVIEW.md").write_text(review_markdown(relative_path, queue), encoding="utf-8")

    now = utc_now()
    existing = registry["sources"].get(relative_path, {})
    target = registry
    if restart:
        # Stage the replacement off-registry until text, locations and a new
        # review queue can be published in a single checked commit.
        target = {**registry, "sources": dict(registry["sources"])}
    target["sources"][relative_path] = {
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
    if not restart:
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
    complete_review(project_root, relative_path, original, target, publish_pending=True,
                    prepared_inventory=prepared_inventory, restart=restart, published_decisions=published_decisions)
    registry["sources"][relative_path] = target["sources"][relative_path]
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


def complete_review(project_root, relative_path, original, registry, publish_pending=False, prepared_inventory=None,
                    restart=None, published_decisions=None):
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
    recorded_count = len(corrections)
    pending_edits = publish_pending and published_decisions is not None and published_decisions != corrections
    if pending_edits:
        corrections = published_decisions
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
        if page.get('pdfTextExtraction') and not correction:
            metadata['pdfTextExtraction'] = page['pdfTextExtraction']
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
        if page.get("rawAzurePath"):
            metadata["ocrProvider"] = "azure-document-intelligence"
            metadata["ocrRawResultPath"] = page["rawAzurePath"]
            metadata["ocrLayoutPath"] = page["rawLayoutPath"]
        if page.get("rawTsvPath"):
            metadata["ocrTsvPath"] = page["rawTsvPath"]
        append_page(lines, entries, relative_path, page["page"], text, kind, metadata)

    pdf_metadata = {}
    if original.suffix.lower() == '.pdf':
        from pdf_inventory import prepare_inventory, cached_inventory
        from pdf_source import retain_registered_pdf_text
        inventory = prepared_inventory if prepared_inventory is not None else prepare_inventory(project_root, relative_path, original, registry)
        latest_inventory = None if restart else cached_inventory(project_root, relative_path, original, registry)
        if latest_inventory and latest_inventory['scanComplete']:
            inventory = latest_inventory
        if inventory['sourceSha256'] != manifest['sourceFingerprint']:
            raise ValueError('Source changed during OCR review publication')
        pdf_metadata['pdfInventory'] = inventory
        pdf_metadata['pdfAppearanceReviews'] = {} if restart else retain_registered_pdf_text(project_root, relative_path,
            registry['sources'][relative_path], inventory, lines, entries)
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
    no_review_required = publish_pending and not required and not unresolved and not pending_edits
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
            "ocrRecordedDecisionCount": recorded_count,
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
        **({"documentRestart": restart} if restart else {}),
        "expectedMapSha256": (registry["sources"][relative_path].get("lastProcessed") or {}).get("locationMapSha256"),
    })
    # The caller's failure handler must see only the last committed generation,
    # never a candidate that the registry rejected.
    registry["sources"][relative_path] = publication_registry["sources"][relative_path]
    # Do not announce completed review in the manifest before the registry
    # commit succeeds. A rejected publication retains the previous committed text.
    if any(page.get('reviewImage') or page.get('nativeTextBaseline') for page in manifest['pages']):
        current = registry['sources'][relative_path]['lastProcessed']
        manifest['publishedArtifacts'] = dict(canonicalTextSha256=current['canonicalTextSha256'],
            locationMapSha256=current['locationMapSha256'],
            correctionsSha256=file_fingerprint(ocr_root/'corrections.jsonl'),
            queueSha256=file_fingerprint(ocr_root/'review-queue.json'))
    write_json(ocr_root / "manifest.json", manifest)
    (artifact_root / "OCR_REVIEW.md").write_text(review_markdown(relative_path, queue, not publish_pending, unresolved, corrections), encoding="utf-8")
    print(f"{'Published unreviewed OCR text' if publish_pending else 'Completed OCR review'} for {console_safe(relative_path)}.")


def main():
    parser = argparse.ArgumentParser(description="Prepare readable text for one approved EditorLM PDF or image source.")
    parser.add_argument("--project-root", default=".")
    parser.add_argument("--source", required=True)
    parser.add_argument("--languages", default=DEFAULT_LANGUAGES, help="Captured source-specific OCR language codes; never changes project defaults.")
    parser.add_argument("--complete-review", action="store_true")
    parser.add_argument("--restart-document", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--agent-vision", action="store_true", help="Render non-selectable pages for Codex visual transcription without running OCR.")
    parser.add_argument("--agent-vision-pages", help="Comma-separated 1-based pages or ranges to route through agent vision; other non-selectable pages use Azure OCR.")
    args = parser.parse_args()
    if args.restart_document and (args.complete_review or args.agent_vision or args.agent_vision_pages):
        raise SystemExit("Document reprocessing cannot be combined with review operations.")
    codes = args.languages.split("+")
    if (not 1 <= len(codes) <= 12 or len(set(codes)) != len(codes)
            or any(not re.fullmatch(r"auto|[a-z]{3}(?:_[a-z]{3,8})?", code) for code in codes)
            or 'auto' in codes and len(codes)!=1):
        raise SystemExit("ocr_languages_invalid")
    # OCR keeps two complete provenance digests in its directory hierarchy.
    # Use a consistent root for all reads, writes and containment checks so
    # Windows with long paths disabled still sees the same relative records.
    project_root = local_io_root(Path(args.project_root).resolve())
    relative_path = source_path(project_root, args.source)
    original = existing_project_path(project_root, relative_path)
    try:
        original.relative_to((project_root / "sources").resolve())
    except ValueError as error:
        raise SystemExit("--source must resolve inside sources/.") from error
    if not original.is_file():
        raise SystemExit(f"Source does not exist: {relative_path}")
    lock_root = project_root / ".editorlm" / "ocr-review-locks" / hashlib.sha256(relative_path.encode("utf-8")).hexdigest()
    # All eager inventory parsing finishes before taking the source review lock.
    prepared_inventory = None
    inventory_error = None
    if original.suffix.lower() == '.pdf':
        from pdf_inventory import prepare_inventory
        snapshot = read_registry(project_root / '.editorlm' / 'state' / 'source-registry.json')
        if snapshot['sources'].get(relative_path, {}).get('sourceSha256') == file_fingerprint(original):
            try:
                if args.restart_document:
                    from pdf_inventory import bounded_inventory_pdf
                    from registry_state import require_document_restart
                    require_document_restart(project_root, relative_path, snapshot['sources'][relative_path], 'ocr')
                    prepared_inventory = bounded_inventory_pdf(original)
                else:
                    prepared_inventory = prepare_inventory(project_root, relative_path, original, snapshot)
            except Exception as error:
                inventory_error = error
    with registry_lock(lock_root):
        registry = read_registry(project_root / ".editorlm" / "state" / "source-registry.json")
        try:
            if inventory_error is not None: raise inventory_error
            if args.complete_review:
                complete_review(project_root, relative_path, original, registry, prepared_inventory=prepared_inventory)
            else:
                if args.agent_vision and args.agent_vision_pages:
                    raise ValueError("Use either --agent-vision or --agent-vision-pages, not both.")
                process_ocr(project_root, relative_path, original, registry, args.agent_vision, parse_page_selection(args.agent_vision_pages), "+".join(sorted(codes)), prepared_inventory=prepared_inventory, restart_document=args.restart_document)
        except (SourceRegistrationPending, OcrReviewIncomplete, azure_ocr.AzureOcrPending) as error:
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
