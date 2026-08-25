/** Build the managed, manifest-driven source-page evidence PDF tool. */
export function buildEvidencePdfTool(): string {
  return String.raw`#!/usr/bin/env python3
import argparse
import hashlib
import json
import os
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath


def sha256_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def normalized_relative(value, required_root, suffix=None):
    if not isinstance(value, str) or not value.strip() or "\\" in value:
        raise ValueError(f"Path must be a non-empty POSIX relative path beneath {required_root}/.")
    path = PurePosixPath(value.strip())
    if path.is_absolute() or ".." in path.parts or not path.parts or path.parts[0] != required_root:
        raise ValueError(f"Path must remain beneath {required_root}/: {value}")
    if suffix and path.suffix.lower() != suffix:
        raise ValueError(f"Path must end with {suffix}: {value}")
    return path.as_posix()


def resolved_inside(project_root, relative_path):
    target = (project_root / Path(*PurePosixPath(relative_path).parts)).resolve()
    try:
        target.relative_to(project_root)
    except ValueError as error:
        raise ValueError("EditorLM path escaped the active project.") from error
    return target


def load_registry(project_root):
    path = project_root / ".editorlm" / "state" / "source-registry.json"
    value = json.loads(path.read_text(encoding="utf-8"))
    if value.get("schemaVersion") != 1 or not isinstance(value.get("sources"), dict):
        raise ValueError("The EditorLM source registry is invalid.")
    return value


def validate_source(project_root, registry, relative_path):
    record = registry["sources"].get(relative_path)
    if not isinstance(record, dict):
        raise ValueError(f"Source is not registered: {relative_path}")
    processed = record.get("lastProcessed")
    if not isinstance(processed, dict):
        raise ValueError(f"Source has no current registration metadata: {relative_path}")
    source = resolved_inside(project_root, relative_path)
    if not source.is_file():
        raise ValueError(f"Source does not exist: {relative_path}")
    stats = source.stat()
    expected_size = processed.get("sourceSizeBytes")
    expected_modified = processed.get("sourceModifiedAtMs")
    if expected_size != stats.st_size or not isinstance(expected_modified, (int, float)) or abs(expected_modified - stats.st_mtime_ns / 1_000_000) >= 1:
        raise ValueError(f"Source changed after registration: {relative_path}")
    return source


def recover_interrupted_publish(project_root, output_path, manifest_path, transaction_path):
    if not transaction_path.is_file():
        return
    try:
        transaction = json.loads(transaction_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError("Evidence publication recovery marker is invalid; inspect it before retrying.") from error
    expected_output = output_path.relative_to(project_root).as_posix()
    expected_manifest = manifest_path.relative_to(project_root).as_posix()
    if (transaction.get("schemaVersion") != 1 or transaction.get("outputPath") != expected_output or transaction.get("manifestPath") != expected_manifest):
        raise ValueError("Evidence publication recovery marker does not match this output.")
    expected_hashes = {
        output_path: transaction.get("outputSha256"),
        manifest_path: transaction.get("manifestSha256"),
    }
    existing = [path for path in expected_hashes if path.is_file()]
    for path in existing:
        expected_hash = expected_hashes[path]
        if not isinstance(expected_hash, str) or sha256_file(path) != expected_hash:
            raise ValueError("Interrupted evidence output changed after publication; inspect it before retrying.")
    if len(existing) == 1:
        existing[0].unlink()
    transaction_path.unlink()


def build(project_root, selection_relative):
    from pypdf import PdfReader, PdfWriter

    selection_relative = normalized_relative(selection_relative, "draft", ".json")
    selection_path = resolved_inside(project_root, selection_relative)
    selection_bytes = selection_path.read_bytes()
    selection = json.loads(selection_bytes.decode("utf-8"))
    if selection.get("schemaVersion") != 1 or not isinstance(selection.get("pages"), list) or not selection["pages"]:
        raise ValueError("Selection must use schemaVersion 1 and contain at least one page.")
    output_relative = normalized_relative(selection.get("outputPath"), "deliverables", ".pdf")
    output_path = resolved_inside(project_root, output_relative)
    manifest_path = output_path.with_suffix(".manifest.json")
    transaction_path = output_path.with_name(f".{output_path.name}.editorlm-publish.json")
    recover_interrupted_publish(project_root, output_path, manifest_path, transaction_path)
    if output_path.exists() or manifest_path.exists():
        raise ValueError("Evidence PDF or manifest already exists; choose a new output name.")
    output_path.parent.mkdir(parents=True, exist_ok=True)

    registry = load_registry(project_root)
    writer = PdfWriter()
    readers = {}
    source_hashes = {}
    manifest_pages = []
    seen = set()
    for output_index, item in enumerate(selection["pages"], start=1):
        if not isinstance(item, dict):
            raise ValueError("Every selection page must be an object.")
        source_relative = normalized_relative(item.get("sourcePath"), "sources", ".pdf")
        page_number = item.get("pageNumber")
        reason = item.get("reason")
        if not isinstance(page_number, int) or isinstance(page_number, bool) or page_number < 1:
            raise ValueError("Every selected page needs a positive 1-based pageNumber.")
        if not isinstance(reason, str) or not reason.strip():
            raise ValueError("Every selected page needs a reason.")
        identity = (source_relative, page_number)
        if identity in seen:
            raise ValueError(f"Duplicate source page: {source_relative} page {page_number}")
        seen.add(identity)
        if source_relative not in readers:
            source_path = validate_source(project_root, registry, source_relative)
            reader = PdfReader(source_path, strict=False)
            if reader.is_encrypted:
                raise ValueError(f"Encrypted PDFs are not supported: {source_relative}")
            readers[source_relative] = reader
            source_hashes[source_relative] = sha256_file(source_path)
        reader = readers[source_relative]
        if page_number > len(reader.pages):
            raise ValueError(f"Page {page_number} is outside {source_relative} ({len(reader.pages)} pages).")
        writer.add_page(reader.pages[page_number - 1])
        manifest_pages.append({
            "sourcePath": source_relative,
            "sourceSha256": source_hashes[source_relative],
            "sourcePage": page_number,
            "outputPage": output_index,
            "reason": reason.strip(),
        })

    token = f"{os.getpid()}-{uuid.uuid4().hex}"
    temporary_pdf = output_path.with_name(f".{output_path.name}.{token}.tmp")
    temporary_manifest = manifest_path.with_name(f".{manifest_path.name}.{token}.tmp")
    temporary_transaction = transaction_path.with_name(f".{transaction_path.name}.{token}.tmp")
    published_manifest = False
    transaction_active = False
    try:
        with temporary_pdf.open("wb") as handle:
            writer.write(handle)
        verification_reader = PdfReader(temporary_pdf, strict=False)
        if len(verification_reader.pages) != len(manifest_pages):
            raise RuntimeError("Evidence PDF page-count validation failed.")
        output_hash = sha256_file(temporary_pdf)
        manifest = {
            "schemaVersion": 1,
            "createdAt": datetime.now(timezone.utc).isoformat(),
            "selectionPath": selection_relative,
            "selectionSha256": hashlib.sha256(selection_bytes).hexdigest(),
            "outputPath": output_relative,
            "outputSha256": output_hash,
            "copyMethod": "original-pdf-page-objects",
            "byteIdenticalToSources": False,
            "cryptographicSignatureValidityPreserved": False,
            "pages": manifest_pages,
        }
        temporary_manifest.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        json.loads(temporary_manifest.read_text(encoding="utf-8"))
        transaction = {
            "schemaVersion": 1,
            "outputPath": output_relative,
            "manifestPath": manifest_path.relative_to(project_root).as_posix(),
            "outputSha256": output_hash,
            "manifestSha256": sha256_file(temporary_manifest),
        }
        temporary_transaction.write_text(json.dumps(transaction, indent=2) + "\n", encoding="utf-8")
        os.replace(temporary_transaction, transaction_path)
        transaction_active = True
        os.replace(temporary_manifest, manifest_path)
        published_manifest = True
        if os.environ.get("EDITORLM_TEST_MODE") == "1" and os.environ.get("EDITORLM_TEST_INTERRUPT_AFTER_MANIFEST") == "1":
            os._exit(86)
        try:
            os.replace(temporary_pdf, output_path)
        except Exception:
            manifest_path.unlink(missing_ok=True)
            published_manifest = False
            raise
        transaction_path.unlink()
        transaction_active = False
    finally:
        temporary_pdf.unlink(missing_ok=True)
        temporary_manifest.unlink(missing_ok=True)
        temporary_transaction.unlink(missing_ok=True)
        if published_manifest and not output_path.exists():
            manifest_path.unlink(missing_ok=True)
        if transaction_active:
            transaction_path.unlink(missing_ok=True)
    print(json.dumps({"outputPath": output_relative, "manifestPath": manifest_path.relative_to(project_root).as_posix(), "pageCount": len(manifest_pages)}))


def main():
    parser = argparse.ArgumentParser(description="Build an EditorLM evidence PDF from an approved source-page selection.")
    parser.add_argument("--project-root", default=".")
    parser.add_argument("--selection", required=True)
    args = parser.parse_args()
    project_root = Path(args.project_root).resolve()
    try:
        build(project_root, args.selection)
    except Exception as error:
        raise SystemExit(f"EditorLM evidence PDF failed: {error}") from error


if __name__ == "__main__":
    main()
`;
}
