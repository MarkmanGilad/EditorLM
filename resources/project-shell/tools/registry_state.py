from source_coverage import source_coverage_complete, extraction_coverage
from project_layout import existing_project_path
from visual_source_contract import valid_visual_map, visual_coverage_complete, valid_docx_inventory
from xlsx_inventory_contract import valid_xlsx_extraction_map
"""Small shared registry commit used by local processors (not an agent tool)."""
import hashlib
import errno
import json
import os
import re
import time
import uuid
import unicodedata
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote
from datetime import datetime


def file_fingerprint(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def atomic_json(path, value):
    atomic_text(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def atomic_text(path, text):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        temporary.write_text(text, encoding="utf-8", newline="")
        # Retry sharing/access contention without deleting the previous file.
        for attempt in range(20):
            try:
                os.replace(temporary, path)
                break
            except OSError as error:
                if attempt == 19 or error.errno not in (errno.EACCES, errno.EPERM, errno.EBUSY):
                    raise
                time.sleep(0.05)
    finally:
        temporary.unlink(missing_ok=True)


OWNERLESS_GRACE_SECONDS = 10
CLEANUP_ATTEMPTS = 20
CLEANUP_DELAY_SECONDS = 0.05


class RegistryBusyError(RuntimeError):
    code = "registry_busy"


def remove_lock_owner(lock):
    for attempt in range(CLEANUP_ATTEMPTS):
        try:
            (lock / "owner").unlink()
            return
        except FileNotFoundError:
            return
        except OSError as error:
            if attempt + 1 >= CLEANUP_ATTEMPTS or error.errno not in (errno.EBUSY, errno.EPERM, errno.EACCES):
                raise
            time.sleep(CLEANUP_DELAY_SECONDS)


def remove_lock_directory(lock):
    for attempt in range(CLEANUP_ATTEMPTS):
        try:
            lock.rmdir()
            return
        except FileNotFoundError:
            return
        except OSError as error:
            if error.errno not in (errno.EBUSY, errno.ENOTEMPTY, errno.EPERM, errno.EACCES):
                break
            if attempt + 1 < CLEANUP_ATTEMPTS:
                time.sleep(CLEANUP_DELAY_SECONDS)
    # Owner was removed first; an old empty directory can be recovered later.
    import sys
    print("Source registry lock cleanup deferred; automatic recovery will retry.", file=sys.stderr)


def create_lock_directory(lock):
    # Windows can briefly deny mkdir while another process closes a deleted
    # directory. Retry that OS condition only; never remove or steal a lock.
    for attempt in range(5):
        try:
            lock.mkdir()
            return
        except PermissionError as error:
            if getattr(error, "winerror", None) != 5 or attempt == 4:
                raise
            time.sleep(CLEANUP_DELAY_SECONDS)


@contextmanager
def registry_lock(root):
    lock = Path(root) / ".editorlm/state/source-registry.lock"
    lock.parent.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + 30
    while True:
        try:
            create_lock_directory(lock)
            with (lock / "owner").open("x", encoding="utf-8") as owner_file:
                owner_file.write(str(os.getpid()))
            break
        except FileExistsError:
            try:
                owner = int((lock / "owner").read_text(encoding="utf-8"))
                # Windows os.kill(pid, 0) can terminate a process; use OpenProcess there.
                alive = True
                if os.name == "nt":
                    import ctypes
                    kernel = ctypes.windll.kernel32
                    kernel.OpenProcess.restype = ctypes.c_void_p
                    handle = kernel.OpenProcess(0x1000, False, owner)
                    if handle:
                        exit_code = ctypes.c_ulong()
                        kernel.GetExitCodeProcess(ctypes.c_void_p(handle), ctypes.byref(exit_code))
                        alive = exit_code.value == 259
                        kernel.CloseHandle(ctypes.c_void_p(handle))
                    else:
                        alive = kernel.GetLastError() != 87
                else:
                    try:
                        os.kill(owner, 0)
                    except ProcessLookupError:
                        alive = False
                if not alive:
                    abandoned = lock.with_name(lock.name + ".abandoned-" + uuid.uuid4().hex)
                    lock.rename(abandoned)
                    remove_lock_owner(abandoned)
                    remove_lock_directory(abandoned)
            except (OSError, ValueError):
                pass
            # Atomic rmdir refuses a newly written owner; never rename an empty
            # candidate. Match the Node grace period for owner publication.
            try:
                if time.time() - lock.stat().st_mtime >= OWNERLESS_GRACE_SECONDS and not any(lock.iterdir()):
                    lock.rmdir()
            except OSError:
                pass
            if time.monotonic() >= deadline:
                raise RegistryBusyError("registry_busy: Source registry is busy; retry after current operation. Existing processing results are preserved.")
            time.sleep(0.025)
    try:
        yield
    finally:
        try:
            remove_lock_owner(lock)
            remove_lock_directory(lock)
        except OSError:
            import sys
            print("Source registry owner cleanup failed; preserve the registry and retry later.", file=sys.stderr)


def clean(value):
    return re.sub(r"[\r\n]+", " ", str(value)).replace("<", "").replace(">", "").strip()


def link(value):
    return "[" + clean(value).replace("[", "").replace("]", "") + "](../../../" + quote(value, safe="/~()*!.'-") + ")"


def current_summary_requirement(record):
    policy = (record.get("navigation") or {}).get("summaryRequirement")
    nonempty = lambda v, limit=4000: isinstance(v, str) and bool(v.strip()) and len(v) <= limit
    digest = lambda v: isinstance(v, str) and bool(re.fullmatch(r"[a-f0-9]{64}", v))
    if not isinstance(policy, dict) or set(policy) - {"status", "decidedBy", "reason", "sourceSha256", "decidedAt", "explanation", "userRequestQuote", "classification", "managedAsset"}:
        return None
    if policy.get("status") not in ("required", "waived") or not digest(policy.get("sourceSha256")) or policy["sourceSha256"] != record.get("sourceSha256") or not nonempty(policy.get("explanation")) or not nonempty(policy.get("decidedAt"), 64) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z", policy["decidedAt"]):
        return None
    try:
        datetime.fromisoformat(policy["decidedAt"].replace("Z", "+00:00"))
    except ValueError:
        return None
    origin = policy.get("decidedBy")
    if origin == "user":
        valid = policy.get("reason") == "user_decision" and nonempty(policy.get("userRequestQuote")) and "classification" not in policy and "managedAsset" not in policy
    elif origin == "agent":
        c = policy.get("classification")
        version = c.get("version") if isinstance(c, dict) else None
        ranges = c.get("lineRanges") if isinstance(c, dict) else None
        valid = policy.get("reason") == "law_default" and policy["status"] == "waived" and "userRequestQuote" not in policy and "managedAsset" not in policy and isinstance(c, dict) and not set(c) - {"version", "lineRanges"} and isinstance(version, dict) and not set(version) - {"sourceSha256", "canonicalTextSha256"} and version.get("sourceSha256") == policy["sourceSha256"] and digest(version.get("canonicalTextSha256")) and isinstance(ranges, list) and 0 < len(ranges) <= 20 and all(isinstance(r, str) and re.fullmatch(r"\[L[1-9][0-9]*(?:-L[1-9][0-9]*)?\]", r) for r in ranges)
    else:
        a = policy.get("managedAsset")
        valid = origin == "editorlm" and policy.get("reason") == "managed_source" and policy["status"] == "waived" and "userRequestQuote" not in policy and "classification" not in policy and isinstance(a, dict) and not set(a) - {"packageId", "packageVersion", "sourceVersion", "sha256"} and a.get("packageId") == "medical.il-disability" and isinstance(a.get("packageVersion"), str) and re.fullmatch(r"\d+\.\d+\.\d+", a["packageVersion"]) and nonempty(a.get("sourceVersion")) and a.get("sha256") == policy["sourceSha256"]
    return policy if valid else None


def invalidate_summary_requirement(record):
    nav = record.get("navigation") or {}
    policy = nav.get("summaryRequirement")
    if isinstance(policy, dict) and policy.get("sourceSha256") != record.get("sourceSha256"):
        del nav["summaryRequirement"]
        nav["complete"] = False
        nav["stale"] = True


def render_corpus(registry):
    lines = ["# Corpus Map", "", "Generated from source-registry.json. Do not edit.", ""]
    representatives = {}
    for source, record in sorted(registry["sources"].items(), key=lambda item: unicodedata.normalize("NFC", item[0])):
        source = unicodedata.normalize("NFC", source)
        nav = record.get("navigation") or {}
        processed = record.get("lastProcessed") or {}
        version = nav.get("version") or {}
        current = bool(nav) and version.get("sourceSha256") == record.get("sourceSha256") and version.get("canonicalTextSha256") == processed.get("canonicalTextSha256")
        outcome = record.get("lastAttempt", {}).get("outcome")
        policy = current_summary_requirement(record)
        waived = policy is not None and policy["status"] == "waived"
        summary_ready = not nav.get("generalSummaryPath") and not nav.get("contextSummaries") if waived else nav.get("summaryKind") == "combined" and nav.get("generalSummaryPath") and (nav.get("context") or "").strip() and nav.get("summaryHashes", {}).get(nav.get("generalSummaryPath"))
        complete = source_coverage_complete(record, source) and visual_coverage_complete(record, source) and summary_ready and nav.get("complete") and not nav.get("stale") and (nav.get("description") or "").strip() and current and outcome == "processed" and not processed.get("ocrUnresolvedCount") and processed.get("ocrReviewStatus") != "complete-with-limitations"
        status = "complete" if complete else "stale" if nav and (not current or nav.get("stale")) else "failed" if outcome == "failed" else "incomplete"
        description = clean(nav["description"]) + ("" if current else " (stale)") if nav.get("description") else "Not yet described"
        lines += ["## " + clean(source), "- Source: " + link(source), "- Status: " + status, "- Description: " + description]
        lines.append("- Summary requirement: " + (policy["status"] + " (" + policy["reason"] + ")" if policy else "required"))
        fingerprint = record.get("sourceSha256")
        if isinstance(fingerprint, str) and re.fullmatch(r"[a-f0-9]{64}", fingerprint) and ("sourceSha256" not in processed or processed["sourceSha256"] == fingerprint):
            if fingerprint in representatives:
                value = representatives[fingerprint]
                fence = "`" * (1 + max([0] + [len(run) for run in re.findall(r"`+", value)]))
                pad = " " if value.startswith("`") or value.endswith("`") or (value.startswith(" ") and value.endswith(" ")) else ""
                lines.append("- Duplicate of: " + fence + pad + value + pad + fence)
            else:
                representatives[fingerprint] = source
        for title, value in [("Canonical text", processed.get("parsedTextPath")), ("Location map", processed.get("locationMapPath")), ("Combined summary", nav.get("generalSummaryPath"))]:
            if value:
                lines.append("- " + title + ": " + link(value))
        for identifier, summary in sorted(nav.get("contextSummaries", {}).items()):
            summary_version = summary["version"]
            summary_current = summary_version.get("sourceSha256") == record.get("sourceSha256") and summary_version.get("canonicalTextSha256") == processed.get("canonicalTextSha256")
            summary_state = "stale" if not summary_current or summary.get("stale") else "complete" if summary.get("complete") else "incomplete"
            lines.append("- Additional context " + identifier + " (" + summary_state + "): " + link(summary["path"]) + " — " + clean(summary["context"]))
        if nav.get("context"):
            lines.append("- Context: " + clean(nav["context"]))
        if processed.get("ocrUnresolvedCount"):
            lines.append("- Unresolved pages: " + str(processed["ocrUnresolvedCount"]))
        lines.append("")
    return "\n".join(lines)


def save_registry_state(root, supplied, entry):
    root = Path(root)
    state = root / ".editorlm/state"
    target = state / "source-registry.json"
    source = entry["relativePath"]
    with registry_lock(root):
        previous = target.read_bytes().decode("utf-8") if target.exists() else None
        recovery = " Preserve .editorlm/state/source-registry.json. Check and restore .editorlm/state/source-registry.json.bak if valid; if no valid backup exists, request recovery assistance. Do not reset the registry automatically."
        try:
            current = json.loads(previous) if previous is not None else {"schemaVersion": 1, "sources": {}}
        except json.JSONDecodeError as error:
            raise ValueError("Source registry JSON is damaged." + recovery) from error
        if not isinstance(current, dict) or current.get("schemaVersion") != 1 or not isinstance(current.get("sources"), dict):
            raise ValueError("Invalid source registry schema." + recovery)
        incoming = supplied["sources"][source]
        record = {**current["sources"].get(source, {}), **incoming}
        # Never replace navigation with a snapshot taken before a long OCR run.
        if "navigation" in current["sources"].get(source, {}):
            record["navigation"] = current["sources"][source]["navigation"]
        else:
            record.pop("navigation", None)  # A removed decision cannot return from an old processor snapshot.
        if entry.get("outcome") == "processed":
            record.pop("ocrPending", None)
        record["sourceSha256"] = file_fingerprint(existing_project_path(root, source))
        invalidate_summary_requirement(record)
        expected = (incoming.get("lastProcessed") or {}).get("sourceSha256") if entry.get("outcome") == "processed" else (incoming.get("ocrPending") or {}).get("sourceFingerprint")
        if entry.get("outcome") != "failed" and expected and expected != record["sourceSha256"]:
            raise ValueError("Source changed during processing; canonical output was not registered as current.")
        processed = record.get("lastProcessed")
        if entry.get("outcome") == "processed" and processed:
            processed["sourceSha256"] = record["sourceSha256"]
            canonical = existing_project_path(root, processed["parsedTextPath"]) if processed.get("parsedTextPath") else None
            processed["canonicalTextSha256"] = file_fingerprint(canonical) if canonical else None
            if processed.get("locationMapPath"):
                map_path = root / processed["locationMapPath"]
                location_map = json.loads(map_path.read_text(encoding="utf-8"))
                location_map["sourceSha256"] = record["sourceSha256"]
                location_map["canonicalTextSha256"] = processed["canonicalTextSha256"]
                atomic_json(map_path, location_map)
                processed["locationMapSha256"] = file_fingerprint(map_path)
                if record.get('format') == 'pdf' and location_map.get('pdfInventory', {}).get('inventoryVersion') == 1:
                    processed['pdfInventoryVersion'] = 1
                    pages = location_map['pdfInventory']['pages']
                    reviews = location_map.get('pdfAppearanceReviews') or {}
                    states = [reviews.get(page['elementId'], {}).get('status', 'pending') for page in pages]
                    processed['visualCoverage'] = dict(sourceSha256=record['sourceSha256'],
                        canonicalTextSha256=processed['canonicalTextSha256'], locationMapSha256=processed['locationMapSha256'],
                        occurrenceCount=len(pages), resolvedCount=sum(s in ('reviewed', 'not_material') for s in states),
                        pendingCount=states.count('pending'), unresolvedCount=states.count('unresolved'))
                if processed.get('sourceContainer') == 'xlsx':
                    if not valid_xlsx_extraction_map(location_map):
                        raise ValueError('Current XLSX inventory and occurrence map required before publication.')
                    processed['xlsxInventoryBinding'] = dict(version=1, sourceSha256=record['sourceSha256'],
                        canonicalTextSha256=processed['canonicalTextSha256'], locationMapSha256=processed['locationMapSha256'])
                    count = len(location_map['xlsxInventory']['visuals'])
                    processed['visualCoverage'] = dict(sourceSha256=record['sourceSha256'],
                        canonicalTextSha256=processed['canonicalTextSha256'], locationMapSha256=processed['locationMapSha256'],
                        occurrenceCount=count, resolvedCount=0, pendingCount=count, unresolvedCount=0)
                if record.get('format') == 'docx':
                    if not valid_docx_inventory(location_map.get('docxInventory'), record['sourceSha256']):
                        raise ValueError('Current DOCX inventory required before publication.')
                    processed['docxInventoryBinding'] = dict(version=5, sourceSha256=record['sourceSha256'],
                        canonicalTextSha256=processed['canonicalTextSha256'], locationMapSha256=processed['locationMapSha256'])
                if record.get("format") in ("pptx", "notebook", "docx"):
                    processed.pop("visualCoverage", None)
                    if location_map.get("schemaVersion") in (5, 6):
                        if not valid_visual_map(location_map):
                            raise ValueError("Invalid visual source location map.")
                        items = [item for asset in location_map["visualAssets"] for item in asset["occurrences"]]
                        states = [(item.get("review") or {}).get("status", "pending") for item in items]
                        processed["visualCoverage"] = {
                            "sourceSha256": record["sourceSha256"], "canonicalTextSha256": processed["canonicalTextSha256"],
                            "locationMapSha256": processed["locationMapSha256"], "occurrenceCount": len(items),
                            "resolvedCount": sum(state in ("reviewed", "not_material") for state in states),
                            "pendingCount": sum(state not in ("reviewed", "not_material", "unresolved") for state in states),
                            "unresolvedCount": states.count("unresolved"),
                        }

            processed["coverage"] = extraction_coverage(existing_project_path(root, source), record, location_map if processed.get("locationMapPath") else {})

            navigation = record.get("navigation")
            if navigation and navigation.get("version") != {"sourceSha256": record["sourceSha256"], "canonicalTextSha256": processed["canonicalTextSha256"]}:
                navigation["complete"] = False
                navigation["stale"] = True
            for summary in (navigation or {}).get("contextSummaries", {}).values():
                if summary.get("version") != {"sourceSha256": record["sourceSha256"], "canonicalTextSha256": processed["canonicalTextSha256"]}:
                    summary["complete"] = False
                    summary["stale"] = True
        current["sources"][source] = record
        current["updatedAt"] = entry["at"]
        if previous is not None:
            atomic_text(target.with_name(target.name + ".bak"), previous)
        atomic_json(target, current)
        supplied["sources"][source] = record
        # A failed refresh must not turn a successful processor commit into failure.
        try:
            atomic_text(root / ".editorlm/knowledge/corpus/CORPUS_MAP.md", render_corpus(current))
        except OSError as error:
            print("Corpus refresh failed; registry saved and last valid map retained: " + str(error))
        with (state / "processing-log.jsonl").open("a", encoding="utf-8") as log:
            log.write(json.dumps(entry) + "\n")
