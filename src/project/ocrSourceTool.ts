export function buildOcrSourceScript(): string {
  return String.raw`#!/usr/bin/env python
"""EditorLM local OCR pipeline for one approved PDF or image source."""

import argparse
import csv
import hashlib
import io
import json
import os
import platform
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath


SCHEMA_VERSION = 1
PROCESSOR_VERSION = 2
OCR_DPI = 300
LANGUAGES = "eng+heb"
LOW_CONFIDENCE = 70.0
EXPECTED_TESSDATA_HASHES = {
    "eng": "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2",
    "heb": "11f9e43ab227f786352a50f75c94c2e9906f1baba86d93276da19da7ce0904db",
    "osd": "9cf5d576fcc47564f11265841e5ca839001e7e6f38ff7f7aacf46d15a96b00ff",
}
SUPPORTED_IMAGES = {".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp"}
SUPPORTED = SUPPORTED_IMAGES | {".pdf"}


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


def source_path(value):
    value = value.replace("\\", "/")
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or len(path.parts) < 2 or path.parts[0] != "sources":
        raise ValueError("--source must be a relative file path beneath sources/.")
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
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
        if parsed.get("schemaVersion") == 1 and isinstance(parsed.get("sources"), dict):
            return parsed
    except (FileNotFoundError, json.JSONDecodeError):
        pass
    return {"schemaVersion": 1, "updatedAt": "1970-01-01T00:00:00Z", "sources": {}}


def save_state(project_root, registry, entry):
    state = project_root / ".editorlm" / "state"
    state.mkdir(parents=True, exist_ok=True)
    registry["updatedAt"] = utc_now()
    write_json(state / "source-registry.json", registry)
    with (state / "processing-log.jsonl").open("a", encoding="utf-8") as log:
        log.write(json.dumps(entry, ensure_ascii=False) + "\n")


def runtime_command():
    override = os.environ.get("EDITORLM_TESSERACT_COMMAND_JSON")
    if override:
        if os.environ.get("EDITORLM_OCR_TEST_MODE") != "1":
            raise ValueError("The Tesseract command override is available only to EditorLM's automated OCR tests.")
        command = json.loads(override)
        if not isinstance(command, list) or not command or not all(isinstance(item, str) and item for item in command):
            raise ValueError("EDITORLM_TESSERACT_COMMAND_JSON must be a non-empty JSON string array.")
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


def verify_runtime():
    command, tessdata, executable = runtime_command()
    test_override = os.environ.get("EDITORLM_OCR_TEST_MODE") == "1" and bool(os.environ.get("EDITORLM_TESSERACT_COMMAND_JSON"))
    if executable is not None and not executable.is_file():
        raise RuntimeError("EditorLM OCR runtime is unavailable. Repair or update the EditorLM installation.")
    language_hashes = []
    for language in ("eng", "heb", "osd"):
        language_path = tessdata / f"{language}.traineddata"
        if not language_path.is_file():
            raise RuntimeError(f"EditorLM OCR language data is missing: {language}.traineddata")
        language_hash = file_fingerprint(language_path)
        if not test_override and language_hash != EXPECTED_TESSDATA_HASHES[language]:
            raise RuntimeError(f"EditorLM OCR language data failed its integrity check: {language}.traineddata")
        language_hashes.append(f"{language}:{language_hash}")
    result = subprocess.run(command + ["--version"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if result.returncode != 0:
        raise RuntimeError("EditorLM could not start its Tesseract OCR runtime.")
    first_line = (result.stdout or result.stderr).splitlines()
    version = first_line[0].strip() if first_line else "Tesseract 5"
    if not re.search(r"tesseract\s+v?5(?:\.|\b)", version, re.IGNORECASE):
        raise RuntimeError(f"EditorLM requires Tesseract 5; found: {version}")
    runtime_signature = hashlib.sha256(
        f"{version}|{LANGUAGES}|{OCR_DPI}|{'|'.join(language_hashes)}".encode("utf-8")
    ).hexdigest()
    return command, tessdata, version, runtime_signature


def run_tesseract(command, tessdata, arguments):
    result = subprocess.run(
        command + arguments,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env={**os.environ, "TESSDATA_PREFIX": str(tessdata)},
    )
    if result.returncode != 0:
        detail = clean(result.stderr or result.stdout)[:500]
        raise RuntimeError(f"Tesseract OCR failed: {detail or 'unknown error'}")
    return result


def orient_image(image, image_path, command, tessdata):
    try:
        result = run_tesseract(command, tessdata, [str(image_path), "stdout", "--tessdata-dir", str(tessdata), "-l", "osd", "--psm", "0"])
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
    with path.open("r", encoding="utf-8-sig", errors="replace", newline="") as handle:
        for row in csv.DictReader(handle, delimiter="\t"):
            text = clean(row.get("text", ""))
            if row.get("level") != "5" or not text:
                continue
            try:
                confidence = float(row.get("conf", "-1"))
                left = int(row.get("left", "0"))
                top = int(row.get("top", "0"))
                width = int(row.get("width", "0"))
                height = int(row.get("height", "0"))
            except ValueError:
                continue
            words.append({
                "text": text,
                "confidence": confidence,
                "bbox": {"left": left, "top": top, "width": width, "height": height},
            })
    return words


def ocr_image(image_path, raw_base, command, tessdata):
    raw_base.parent.mkdir(parents=True, exist_ok=True)
    run_tesseract(command, tessdata, [
        str(image_path), str(raw_base), "--tessdata-dir", str(tessdata),
        "-l", LANGUAGES, "--oem", "1", "--psm", "3", "txt", "tsv",
    ])
    text_path = raw_base.with_suffix(".txt")
    tsv_path = raw_base.with_suffix(".tsv")
    if not text_path.is_file() or not tsv_path.is_file():
        raise RuntimeError("Tesseract did not create the required text and TSV artifacts.")
    return text_path.read_text(encoding="utf-8", errors="replace"), parse_tsv(tsv_path)


def text_anomalies(text, words):
    reasons = []
    normalized = clean(text)
    if not normalized:
        reasons.append("empty-output")
    elif len(normalized) < 40:
        reasons.append("unexpectedly-short")
    printable = sum(character.isalnum() or character.isspace() or character in ".,;:!?()[]{}'\"-/" for character in normalized)
    if normalized and printable / len(normalized) < 0.75:
        reasons.append("character-noise")
    low = [word for word in words if word["confidence"] < LOW_CONFIDENCE]
    if low:
        reasons.append("low-confidence")
    return reasons, low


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


def reusable_page(previous, expected_mode, paths):
    if not previous or previous.get("mode") != expected_mode:
        return False
    if not paths["rawText"].is_file():
        return False
    return expected_mode == "selectable" or (paths["image"].is_file() and paths["rawTsv"].is_file())


def build_review_queue(project_root, manifest):
    queue = []
    ocr_pages = [page for page in manifest["pages"] if page["mode"] == "ocr"]
    for ordinal, page in enumerate(ocr_pages):
        raw_text = project_root / Path(*PurePosixPath(page["rawTextPath"]).parts)
        raw_tsv = project_root / Path(*PurePosixPath(page["rawTsvPath"]).parts)
        text = raw_text.read_text(encoding="utf-8", errors="replace")
        words = parse_tsv(raw_tsv)
        reasons, low = text_anomalies(text, words)
        sample_value = int(hashlib.sha256(f"{manifest['sourceFingerprint']}:{page['page']}".encode()).hexdigest()[:8], 16)
        if ordinal == 0 or sample_value % 10 == 0:
            reasons.append("deterministic-sample")
        reasons = list(dict.fromkeys(reasons))
        if reasons:
            queue.append({
                "id": f"page-{page['page']:04d}",
                "page": page["page"],
                "reasons": reasons,
                "imagePath": page["imagePath"],
                "rawTextPath": page["rawTextPath"],
                "lowConfidenceRegions": low,
            })
    return queue


def review_markdown(source, queue, complete=False, unresolved=0):
    if complete:
        suffix = f" with {unresolved} unresolved page(s)" if unresolved else ""
        return f"# OCR Review\n\nReview complete{suffix}. The canonical reviewed text is parsed-text.txt.\n"
    lines = [
        "# OCR Review", "",
        f"Source: {source}", "",
        "Compare every queued page with its rendered image. Add one JSON object per line to ocr/corrections.jsonl using the page item ID and status confirmed, corrected, or unresolved. For corrected, include the complete visibly supported page text as reviewedText; for unresolved, include a short note and any readable reviewedText. Never guess.", "",
    ]
    for item in queue:
        lines.extend([f"- {item['id']} — {', '.join(item['reasons'])}; image {item['imagePath']}; raw text {item['rawTextPath']}"])
    return "\n".join(lines) + "\n"


def process_ocr(project_root, relative_path, original, registry):
    command, tessdata, engine_version, runtime_signature = verify_runtime()
    fingerprint = file_fingerprint(original)
    identifier = artifact_id(relative_path)
    artifact_root = project_root / ".editorlm" / "processed" / identifier
    ocr_root = artifact_root / "ocr"
    manifest_path = ocr_root / "manifest.json"
    previous = {}
    try:
        candidate = json.loads(manifest_path.read_text(encoding="utf-8"))
        if (candidate.get("sourceFingerprint") == fingerprint
                and candidate.get("processorVersion") == PROCESSOR_VERSION
                and candidate.get("runtimeSignature") == runtime_signature):
            previous = {page["page"]: page for page in candidate.get("pages", [])}
    except (FileNotFoundError, json.JSONDecodeError):
        pass

    manifest = {
        "schemaVersion": SCHEMA_VERSION,
        "processorVersion": PROCESSOR_VERSION,
        "sourcePath": relative_path,
        "sourceFingerprint": fingerprint,
        "engineVersion": engine_version,
        "runtimeSignature": runtime_signature,
        "languages": LANGUAGES,
        "dpi": OCR_DPI,
        "createdAt": utc_now(),
        "reviewStatus": "processing",
        "pages": [],
    }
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

    for page_number, selected_text in page_inputs:
        paths = page_paths(project_root, ocr_root, page_number)
        mode = "selectable" if suffix == ".pdf" and selectable_is_usable(selected_text) else "ocr"
        old_page = previous.get(page_number)
        if reusable_page(old_page, mode, paths):
            page_record = old_page
        elif mode == "selectable":
            paths["rawText"].parent.mkdir(parents=True, exist_ok=True)
            paths["rawText"].write_text(selected_text.strip() + "\n", encoding="utf-8")
            page_record = {
                "page": page_number, "mode": mode,
                "rawTextPath": relative_artifact(project_root, paths["rawText"]),
            }
        else:
            if suffix == ".pdf":
                image = save_pdf_page(original, page_number - 1, paths["image"])
            else:
                image = image_inputs[page_number - 1]
                paths["image"].parent.mkdir(parents=True, exist_ok=True)
                image.save(paths["image"], format="PNG")
            image, rotation = orient_image(image, paths["image"], command, tessdata)
            text, words = ocr_image(paths["image"], paths["rawBase"], command, tessdata)
            page_record = {
                "page": page_number, "mode": mode, "rotationApplied": rotation,
                "imagePath": relative_artifact(project_root, paths["image"]),
                "rawTextPath": relative_artifact(project_root, paths["rawText"]),
                "rawTsvPath": relative_artifact(project_root, paths["rawTsv"]),
                "wordCount": len(words),
            }
        manifest["pages"].append(page_record)
        write_json(manifest_path, manifest)

    if file_fingerprint(original) != fingerprint:
        raise RuntimeError("The source changed during OCR; retry the source.")
    queue = build_review_queue(project_root, manifest)
    queue_path = ocr_root / "review-queue.json"
    write_json(queue_path, {"schemaVersion": 1, "sourcePath": relative_path, "items": queue})
    corrections_path = ocr_root / "corrections.jsonl"
    if not previous or not corrections_path.exists():
        corrections_path.parent.mkdir(parents=True, exist_ok=True)
        corrections_path.write_text("", encoding="utf-8")
    manifest["reviewStatus"] = "required" if queue else "ready-to-complete"
    manifest["reviewItemCount"] = len(queue)
    write_json(manifest_path, manifest)
    (artifact_root / "OCR_REVIEW.md").write_text(review_markdown(relative_path, queue), encoding="utf-8")

    now = utc_now()
    existing = registry["sources"].get(relative_path, {})
    registry["sources"][relative_path] = {
        "format": "pdf" if suffix == ".pdf" else "image",
        "lastProcessed": existing.get("lastProcessed"),
        "ocrPending": {
            "sourceFingerprint": fingerprint,
            "engineVersion": engine_version,
            "runtimeSignature": runtime_signature,
            "languages": LANGUAGES,
            "ocrPageCount": sum(page["mode"] == "ocr" for page in manifest["pages"]),
            "reviewStatus": manifest["reviewStatus"],
            "reviewQueuePath": relative_artifact(project_root, queue_path),
            "correctionsPath": relative_artifact(project_root, corrections_path),
        },
        "lastAttempt": {"at": now, "outcome": "review-required" if queue else "review-ready"},
    }
    save_state(project_root, registry, {
        "at": now, "operation": "ocr-extraction", "relativePath": relative_path,
        "outcome": registry["sources"][relative_path]["lastAttempt"]["outcome"],
        "ocrPageCount": registry["sources"][relative_path]["ocrPending"]["ocrPageCount"],
        "reviewItemCount": len(queue),
    })
    print(f"Created OCR review artifacts for {console_safe(relative_path)} ({len(queue)} review item(s)).")


def read_corrections(path):
    corrections = {}
    if not path.is_file():
        return corrections
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError as error:
            raise ValueError(f"Invalid corrections.jsonl line {line_number}.") from error
        item_id = item.get("itemId")
        if not isinstance(item_id, str) or item_id in corrections:
            raise ValueError(f"Invalid or duplicate correction item on line {line_number}.")
        corrections[item_id] = item
    return corrections


def append_page(lines, entries, page, text, kind, metadata=None):
    if lines:
        lines.append("")
    start = len(lines) + 1
    page_lines = text.strip().splitlines() or [""]
    lines.extend(page_lines)
    entry = {
        "sourceLocation": f"page[{page}]", "kind": kind,
        "parsedTextLineStart": start, "parsedTextLineEnd": len(lines),
    }
    if metadata:
        entry.update(metadata)
    entries.append(entry)


def complete_review(project_root, relative_path, original, registry):
    identifier = artifact_id(relative_path)
    artifact_root = project_root / ".editorlm" / "processed" / identifier
    ocr_root = artifact_root / "ocr"
    manifest = json.loads((ocr_root / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("sourcePath") != relative_path or manifest.get("sourceFingerprint") != file_fingerprint(original):
        raise ValueError("OCR artifacts are stale because the source changed; rerun OCR.")
    queue = json.loads((ocr_root / "review-queue.json").read_text(encoding="utf-8")).get("items", [])
    corrections = read_corrections(ocr_root / "corrections.jsonl")
    required = {item["id"] for item in queue}
    missing = sorted(required - corrections.keys())
    if missing:
        raise ValueError(f"OCR review is incomplete; missing: {', '.join(missing)}")

    for item_id in required:
        correction = corrections[item_id]
        status = correction.get("status")
        if status not in {"confirmed", "corrected", "unresolved"}:
            raise ValueError(f"OCR review item {item_id} has an invalid status.")
        if status == "corrected" and not clean(correction.get("reviewedText", "")):
            raise ValueError(f"OCR review item {item_id} needs complete reviewedText.")
        if status == "unresolved" and not clean(correction.get("note", "")):
            raise ValueError(f"OCR review item {item_id} needs an uncertainty note.")

    lines, entries, unresolved = [], [], 0
    for page in manifest["pages"]:
        raw_path = project_root / Path(*PurePosixPath(page["rawTextPath"]).parts)
        text = raw_path.read_text(encoding="utf-8", errors="replace")
        item_id = f"page-{page['page']:04d}"
        correction = corrections.get(item_id)
        kind = "pdf-selectable" if page["mode"] == "selectable" else "ocr-unreviewed-sample-not-required"
        metadata = {}
        if correction:
            status = correction["status"]
            if status == "corrected":
                text = correction["reviewedText"]
                kind = "ocr-reviewed-corrected"
            elif status == "confirmed":
                kind = "ocr-reviewed-confirmed"
            else:
                unresolved += 1
                text = correction.get("reviewedText") or text
                text = text.rstrip() + f"\n[OCR uncertainty: {clean(correction['note'])}]\n"
                kind = "ocr-reviewed-unresolved"
            metadata["ocrReviewItem"] = item_id
        elif page["mode"] == "ocr":
            kind = "ocr-high-confidence"
        if page.get("rawTsvPath"):
            metadata["ocrTsvPath"] = page["rawTsvPath"]
        append_page(lines, entries, page["page"], text, kind, metadata)

    canonical_text = "\n".join(lines).strip() + "\n"
    parsed_path = artifact_root / "parsed-text.txt"
    map_path = artifact_root / "location-map.json"
    parsed_path.write_text(canonical_text, encoding="utf-8")
    write_json(map_path, {
        "schemaVersion": 2,
        "format": "pdf" if original.suffix.lower() == ".pdf" else "image",
        "sourcePath": relative_path,
        "parsedTextPath": relative_artifact(project_root, parsed_path),
        "ocrManifestPath": relative_artifact(project_root, ocr_root / "manifest.json"),
        "entries": entries,
    })
    manifest["reviewStatus"] = "complete-with-limitations" if unresolved else "complete"
    manifest["reviewCompletedAt"] = utc_now()
    manifest["unresolvedCount"] = unresolved
    write_json(ocr_root / "manifest.json", manifest)
    (artifact_root / "OCR_REVIEW.md").write_text(review_markdown(relative_path, queue, True, unresolved), encoding="utf-8")

    stats = original.stat()
    now = utc_now()
    registry["sources"][relative_path] = {
        "format": "pdf" if original.suffix.lower() == ".pdf" else "image",
        "lastProcessed": {
            "sourceModifiedAtMs": stats.st_mtime_ns / 1_000_000,
            "sourceSizeBytes": stats.st_size,
            "processedAt": now,
            "processorVersion": PROCESSOR_VERSION,
            "kind": "pdf-ocr-reviewed" if original.suffix.lower() == ".pdf" else "image-ocr-reviewed",
            "characterCount": len(canonical_text),
            "lineCount": len(canonical_text.splitlines()),
            "estimatedTokenCount": max(1, (len(canonical_text) + 3) // 4),
            "structuralUnitCount": len(entries),
            "parsedTextPath": relative_artifact(project_root, parsed_path),
            "locationMapPath": relative_artifact(project_root, map_path),
            "ocrEngineVersion": manifest["engineVersion"],
            "ocrRuntimeSignature": manifest["runtimeSignature"],
            "ocrLanguages": manifest["languages"],
            "ocrPageCount": sum(page["mode"] == "ocr" for page in manifest["pages"]),
            "ocrReviewStatus": manifest["reviewStatus"],
            "ocrUnresolvedCount": unresolved,
        },
        "lastAttempt": {"at": now, "outcome": "processed"},
    }
    save_state(project_root, registry, {
        "at": now, "operation": "ocr-review-completion", "relativePath": relative_path,
        "outcome": "processed", "unresolvedCount": unresolved,
    })
    print(f"Completed OCR review for {console_safe(relative_path)}.")


def main():
    parser = argparse.ArgumentParser(description="OCR one approved EditorLM PDF or image source.")
    parser.add_argument("--project-root", default=".")
    parser.add_argument("--source", required=True)
    parser.add_argument("--complete-review", action="store_true")
    args = parser.parse_args()
    project_root = Path(args.project_root).resolve()
    relative_path = source_path(args.source)
    original = (project_root / Path(*PurePosixPath(relative_path).parts)).resolve()
    try:
        original.relative_to((project_root / "sources").resolve())
    except ValueError as error:
        raise SystemExit("--source must resolve inside sources/.") from error
    if not original.is_file():
        raise SystemExit(f"Source does not exist: {relative_path}")
    registry = read_registry(project_root / ".editorlm" / "state" / "source-registry.json")
    try:
        if args.complete_review:
            complete_review(project_root, relative_path, original, registry)
        else:
            process_ocr(project_root, relative_path, original, registry)
    except Exception as error:
        now = utc_now()
        existing = registry["sources"].get(relative_path, {})
        registry["sources"][relative_path] = {
            **existing,
            "format": "pdf" if original.suffix.lower() == ".pdf" else "image",
            "lastAttempt": {"at": now, "outcome": "failed", "error": str(error)},
        }
        save_state(project_root, registry, {
            "at": now, "operation": "ocr-review-completion" if args.complete_review else "ocr-extraction",
            "relativePath": relative_path, "outcome": "failed", "error": str(error),
        })
        raise SystemExit(f"EditorLM OCR failed: {error}") from error


if __name__ == "__main__":
    main()
`;
}
