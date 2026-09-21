from source_coverage import source_coverage_complete, extraction_coverage, valid_coverage
from project_layout import existing_project_path
from visual_source_contract import valid_visual_map, visual_coverage_complete, valid_docx_inventory
from xlsx_inventory_contract import valid_xlsx_extraction_map
from source_state import (empty_source_registry, validate_source_registry, source_revision, assert_source_revision,
                          publish_canonical_revision, publish_domain_state, fingerprint_canonical_locations, assert_source_operation, valid_active_source_operations)
"""Small shared registry commit used by local processors (not an agent tool)."""
import hashlib
import errno
import json
import os
import re
import time
import uuid
import unicodedata
from copy import deepcopy
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote
from datetime import datetime


def read_registry_file(path):
    try:
        return validate_source_registry(json.loads(Path(path).read_text(encoding='utf-8')))
    except FileNotFoundError:
        return empty_source_registry()
    except json.JSONDecodeError as error:
        raise ValueError('Source registry JSON is damaged. Preserve the existing registry and its backup; do not reset it.') from error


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
    if not isinstance(policy, dict) or set(policy) - {"status", "decidedBy", "reason", "sourceSha256", "decidedAt", "explanation", "userRequestQuote", "scope", "classification", "managedAsset"}:
        return None
    if policy.get("status") not in ("required", "waived") or not digest(policy.get("sourceSha256")) or not nonempty(policy.get("explanation")) or not nonempty(policy.get("decidedAt"), 64) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z", policy["decidedAt"]):
        return None
    try:
        datetime.fromisoformat(policy["decidedAt"].replace("Z", "+00:00"))
    except ValueError:
        return None
    origin = policy.get("decidedBy")
    if policy['sourceSha256'] != record.get('sourceSha256') and not (origin == 'user' and policy.get('scope') != 'version'):
        return None
    if origin != 'user' and 'scope' in policy:
        return None
    if origin == "user":
        valid = policy.get("reason") == "user_decision" and nonempty(policy.get("userRequestQuote")) and "classification" not in policy and "managedAsset" not in policy and ('scope' not in policy or policy['scope'] in ('source', 'version'))
    elif origin == "agent":
        c = policy.get("classification")
        version = c.get("version") if isinstance(c, dict) else None
        ranges = c.get("lineRanges") if isinstance(c, dict) else None
        valid = policy.get("reason") == "law_default" and policy["status"] == "waived" and "userRequestQuote" not in policy and "managedAsset" not in policy and isinstance(c, dict) and not set(c) - {"version", "lineRanges"} and isinstance(version, dict) and not set(version) - {"sourceSha256", "canonicalTextSha256", "sourceId", "versionId", "canonicalRevision"} and version.get("sourceSha256") == policy["sourceSha256"] and digest(version.get("canonicalTextSha256")) and isinstance(ranges, list) and 0 < len(ranges) <= 20 and all(isinstance(r, str) and re.fullmatch(r"\[L[1-9][0-9]*(?:-L[1-9][0-9]*)?\]", r) for r in ranges)
    else:
        a = policy.get("managedAsset")
        valid = origin == "editorlm" and policy.get("reason") == "managed_source" and policy["status"] == "waived" and "userRequestQuote" not in policy and "classification" not in policy and isinstance(a, dict) and not set(a) - {"packageId", "packageVersion", "sourceVersion", "sha256"} and a.get("packageId") == "medical.il-disability" and isinstance(a.get("packageVersion"), str) and re.fullmatch(r"\d+\.\d+\.\d+", a["packageVersion"]) and nonempty(a.get("sourceVersion")) and a.get("sha256") == policy["sourceSha256"]
    return policy if valid else None


def invalidate_summary_requirement(record):
    nav = record.get("navigation") or {}
    policy = nav.get("summaryRequirement")
    if isinstance(policy, dict) and policy.get("sourceSha256") != record.get("sourceSha256") and not current_summary_requirement(record):
        del nav["summaryRequirement"]
        nav["complete"] = False
        nav["stale"] = True


def render_corpus(registry):
    lines = ["# Corpus Map", "", "Generated from source-registry.json. Do not edit.", ""]
    lines.extend(['## Legend', '', '- **Status:** `complete` was checked at the last registry save; `stale` means source or canonical text changed and must be read again; `failed` means follow the recovery action returned by source status; `incomplete` covers every other registered state.', '- **Description `(stale)`:** the recorded description no longer matches current source or canonical text.', '- **Duplicate of:** identical original bytes; it does not merge source identity, evidence, approvals, or embedding scope.', '- **Summary requirement `waived`:** no summary is required; it is not missing evidence and does not state retrieval availability.', '- **Page-scan detection limit:** a recorded coverage limitation to report, not pending agent work.', '- This map reflects the last saved registry state. Use current source status for live readiness or the next action.', ''])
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
        complete = not record.get("relocationRecovery") and source_coverage_complete(record, source) and visual_coverage_complete(record, source) and summary_ready and nav.get("complete") and not nav.get("stale") and (nav.get("description") or "").strip() and current and outcome == "processed" and not processed.get("ocrUnresolvedCount") and processed.get("ocrReviewStatus") in (None, "complete")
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
        coverage = processed.get('coverage')
        if (record.get('format') == 'pdf' and valid_coverage(coverage, 'pdf')
                and coverage['sourceSha256'] == record.get('sourceSha256')
                and coverage['canonicalTextSha256'] == processed.get('canonicalTextSha256')):
            scan_limit = scan_detection_note(record)
            if scan_limit: lines.append('- ' + scan_limit)
            proposals = next((row.get('reviewSuggestions', []) for row in coverage['domains'] if row['id'] == 'appearance'), [])
            if proposals:
                visible = [clean(item['sourceLocation']) + ': vector drawing, not reviewed'
                    + (' (deferred by user)' if item.get('deferred') else '') for item in proposals[:20]]
                more = f'; {len(proposals) - 20} more in the review queue' if len(proposals) > 20 else ''
                lines.append('- Optional visual review: ' + '; '.join(visible) + more + '. Does not block completion.')
        lines.append("")
    return "\n".join(lines)


def scan_detection_note(record):
    processed = record.get('lastProcessed') or {}
    coverage = processed.get('coverage') or {}
    if (record.get('format') != 'pdf' or coverage.get('sourceSha256') != record.get('sourceSha256')
            or coverage.get('canonicalTextSha256') != processed.get('canonicalTextSha256')):
        return ''
    appearance = next((d for d in coverage.get('domains', []) if d.get('id') == 'appearance'), {})
    pages = sorted({item['pageNumber'] for item in appearance.get('scanDetectionLimits', [])
                    if isinstance(item.get('pageNumber'), int) and not isinstance(item['pageNumber'], bool) and item['pageNumber'] > 0})
    if not pages: return ''
    groups = []
    first = last = pages[0]
    for page in pages[1:]:
        if page == last + 1: last = page
        else:
            groups.append(str(first) if first == last else f'{first}-{last}')
            first = last = page
    groups.append(str(first) if first == last else f'{first}-{last}')
    locations = ', '.join(groups[:20]) + (f'; {len(groups) - 20} more ranges in the inventory' if len(groups) > 20 else '')
    return f'Page-scan detection limit (pages {locations}): visual content inside scans is detected only through available OCR review reasons; embedded selectable text is not visual verification.'


def pending_completion_note(root, source, record):
    processed = record.get('lastProcessed') or {}
    ocr = processed.get('ocrReviewPendingCount', 0) + processed.get('ocrUnresolvedCount', 0)
    visual = 'unknown'
    try:
        mapping = {}
        if processed.get('locationMapPath'):
            target = existing_project_path(root, processed['locationMapPath'])
            if file_fingerprint(target) != processed.get('locationMapSha256'): raise ValueError('Changed map')
            mapping = json.loads(target.read_text(encoding='utf-8'))
        domains = (processed.get('coverage') or {}).get('domains', [])
        if record.get('format') == 'pdf' and (mapping.get('pdfInventory') or {}).get('inventoryVersion') == 3:
            reviews = mapping.get('pdfAppearanceReviews') or {}
            visual = sum(1 for page in mapping['pdfInventory']['pages'] if page.get('appearanceRequired')
                         and reviews.get(page['elementId'], {}).get('status') not in ('reviewed', 'not_material'))
        elif record.get('format') == 'docx' or processed.get('sourceContainer') == 'xlsx':
            visual = sum(1 for asset in mapping.get('visualAssets', []) for item in asset['occurrences']
                         if (item.get('review') or {}).get('status') not in ('reviewed', 'not_material'))
        elif record.get('format') in ('markdown', 'html', 'rtf'):
            images = (processed.get('markdownImageInventory') or {}).get('domains', []) if record.get('format') == 'markdown' else [
                d for d in domains if d.get('visualKind') == 'linked-image' or d.get('objectType') in ('img', 'image', 'input')]
            visual = sum(1 for image in images if next((d.get('status') for d in domains if d.get('id') == image['id']), None) not in ('reviewed', 'not_material'))
        elif processed.get('visualCoverage'):
            visual = processed['visualCoverage'].get('pendingCount', 0) + processed['visualCoverage'].get('unresolvedCount', 0)
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return (f'Mandatory review remaining: OCR pages {ocr}; visual occurrences {visual}. '
            'Other coverage gaps may remain; inspect the current review queue and coverage gaps.'
            + (' ' + scan_detection_note(record) if scan_detection_note(record) else ''))


def synchronize_published_source_state(root, source, record, *, renew_revision=False):
    current = record['versions'][record['currentVersion']]
    processed = record.get('lastProcessed') or {}
    if not (record.get('relocationRecovery') or {}).get('canonical') and processed.get('sourceSha256') == record.get('sourceSha256') and processed.get('canonicalTextSha256'):
        changed_artifacts = (current['canonicalTextSha256'] != processed['canonicalTextSha256']
            or current['locationMapSha256'] != processed.get('locationMapSha256')
            or current.get('parsedTextPath') != processed.get('parsedTextPath', source)
            or current.get('locationMapPath') != processed.get('locationMapPath'))
        locations_sha256 = current['locationsSha256']
        if changed_artifacts or renew_revision:
            if file_fingerprint(existing_project_path(root, processed.get('parsedTextPath', source))) != processed['canonicalTextSha256']:
                raise ValueError('Canonical publication changed before registry commit.')
            locations_sha256 = None
            if processed.get('locationMapPath'):
                target = existing_project_path(root, processed['locationMapPath'])
                if file_fingerprint(target) != processed.get('locationMapSha256'):
                    raise ValueError('Location map changed before registry commit.')
                mapping = json.loads(target.read_text(encoding='utf-8'))
                if (mapping.get('sourcePath') != source or mapping.get('sourceSha256') != record['sourceSha256']
                        or mapping.get('canonicalTextSha256') != processed['canonicalTextSha256'] or not isinstance(mapping.get('entries'), list)):
                    raise ValueError('Location map is not bound to the canonical publication.')
                locations_sha256 = fingerprint_canonical_locations(mapping['entries'])
        pending_ocr = (processed.get('ocrReviewPendingCount') or processed.get('ocrUnresolvedCount')
                       or processed.get('ocrReviewStatus') and processed['ocrReviewStatus'] != 'complete')
        finished = not pending_ocr and source_coverage_complete(record, source)
        had_review = ((processed.get('visualCoverage') or {}).get('occurrenceCount', 0) > 0 or processed.get('ocrRequiredReviewCount', 0) > 0 or processed.get('ocrRecordedDecisionCount', 0) > 0
                      or bool((processed.get('markdownImageInventory') or {}).get('images'))
                      or any((d.get('visualKind') == 'linked-image' or d.get('objectType') in ('img', 'image', 'input')) for d in (processed.get('coverage') or {}).get('domains', [])))
        publication = dict(canonicalTextSha256=processed['canonicalTextSha256'], locationMapSha256=processed.get('locationMapSha256'),
                           locationsSha256=locations_sha256, parsedTextPath=processed.get('parsedTextPath', source))
        if processed.get('locationMapPath'):
            publication['locationMapPath'] = processed['locationMapPath']
        completion = (dict(status='finished' if had_review else 'not_required', note='Current coverage has no remaining mandatory obligations.' + (' ' + scan_detection_note(record) if scan_detection_note(record) else '')) if finished
                      else dict(status='pending', note=pending_completion_note(root, source, record)))
        changed = publish_canonical_revision(record, source_revision(record), publication, completion, renew_revision=renew_revision)
        if changed and record.get('navigation'):
            record['navigation'].update(complete=False, stale=True)
            for summary in record['navigation'].get('contextSummaries', {}).values():
                summary.update(complete=False, stale=True)
    attempt = record.get('lastAttempt') or {}
    if attempt.get('outcome') == 'failed':
        publish_domain_state(record, source_revision(record), 'extraction', dict(status='failed', note=str(attempt.get('error', 'Local processing failed.'))[:4000]))
    recovery = record.get('relocationRecovery') or {}
    if recovery.get('canonical'):
        publish_domain_state(record, source_revision(record), 'extraction', dict(status='pending', note='Restore missing or invalid canonical artifacts from the registered original.'))
        publish_domain_state(record, source_revision(record), 'embedding', dict(status='pending', note='Canonical artifacts need recovery; existing vectors are retained.'))
    if recovery:
        publish_domain_state(record, source_revision(record), 'completion', dict(status='pending', note='Source artifacts need recovery before completion can be established.'))
    waived = (current_summary_requirement(record) or {}).get('status') == 'waived'
    if waived:
        publish_domain_state(record, source_revision(record), 'summary', dict(status='not_required', note='A current summary waiver applies.'))
    elif current['domains']['summary']['status'] == 'not_required':
        publish_domain_state(record, source_revision(record), 'summary', dict(status='pending', note='A summary is required.'))
    nav = record.get('navigation') or {}
    receipt = nav.get('summaryPublication') or {}
    expected = {**source_revision(record), 'canonicalTextSha256': current['canonicalTextSha256']}
    summary_valid = False
    if (not waived and not recovery.get('canonical') and receipt.get('path') and receipt.get('path') == nav.get('generalSummaryPath')
            and receipt.get('sha256') == nav.get('summaryHashes', {}).get(receipt['path'])
            and receipt.get('version') == expected):
        try:
            summary_valid = (file_fingerprint(existing_project_path(root, receipt['path'])) == receipt['sha256']
                             and file_fingerprint(existing_project_path(root, source)) == record['sourceSha256']
                             and file_fingerprint(existing_project_path(root, processed.get('parsedTextPath', source))) == current['canonicalTextSha256']
                             and (not processed.get('locationMapPath') or file_fingerprint(existing_project_path(root, processed['locationMapPath'])) == current['locationMapSha256']))
        except (OSError, ValueError):
            pass
    if summary_valid:
        publish_domain_state(record, source_revision(record), 'summary', dict(status='finished', note='The registered combined summary is current.'))
    elif not waived and current['domains']['summary']['status'] == 'finished':
        publish_domain_state(record, source_revision(record), 'summary', dict(status='pending', note='The summary needs reconciliation with the current canonical publication.'))


def reconcile_relocation_recovery(root, source, record):
    recovery = record.get('relocationRecovery')
    if not recovery:
        return
    processed = record.get('lastProcessed') or {}
    try:
        canonical = existing_project_path(root, processed.get('parsedTextPath', source))
        canonical_valid = bool(processed.get('canonicalTextSha256')) and file_fingerprint(canonical) == processed['canonicalTextSha256']
        location = {}
        if processed.get('locationMapPath'):
            target = existing_project_path(root, processed['locationMapPath'])
            location = json.loads(target.read_text(encoding='utf-8'))
            canonical_valid = canonical_valid and file_fingerprint(target) == processed.get('locationMapSha256') and location.get('sourcePath') == source and location.get('sourceSha256') == record['sourceSha256'] and location.get('canonicalTextSha256') == processed['canonicalTextSha256']
        elif record.get('format') not in ('markdown', 'text', 'code'):
            canonical_valid = False
        if canonical_valid:
            recovery['canonical'] = False
        if recovery.get('ocr'):
            pointer = (record.get('ocrPending') or {}).get('reviewQueuePath') or processed.get('ocrManifestPath') or location.get('ocrManifestPath')
            if pointer:
                directory = Path(pointer).parent
                binding = {key: value for key, value in source_revision(record).items() if key != 'canonicalRevision'}
                documents = [json.loads(existing_project_path(root, (directory / name).as_posix()).read_text(encoding='utf-8')) for name in ('manifest.json', 'review-queue.json')]
                if all(value.get('sourcePath') == source and value.get('sourceBinding') == binding for value in documents) and isinstance(documents[0].get('pages'), list) and isinstance(documents[1].get('items'), list):
                    recovery['ocr'] = False
        if not recovery.get('canonical') and not recovery.get('ocr'):
            record.pop('relocationRecovery', None)
    except (OSError, ValueError, TypeError):
        pass  # The identity stays usable for a retry; never fabricate recovery.


def processor_operation(record, incoming):
    """Fence managed workers under the registry lock. Direct processors cannot
    publish across a canonical writer owned by another process."""
    raw = os.environ.get('EDITORLM_SOURCE_OPERATION')
    active = record.get('activeOperations') or {}
    if not raw:
        if active.get('extraction') or active.get('completion'):
            raise ValueError('A managed source operation owns the canonical writer; publication rejected.')
        return None
    try:
        token = json.loads(raw)
    except (ValueError, TypeError) as error:
        raise ValueError('Invalid managed source operation token.') from error
    if not isinstance(token, dict) or set(token) != {'domain', 'operation'}:
        raise ValueError('Invalid managed source operation token.')
    domain, operation = token['domain'], token['operation']
    if domain not in ('extraction', 'completion') or not valid_active_source_operations({domain: operation}):
        raise ValueError('Invalid managed source operation token.')
    expected = (incoming.get('activeOperations') or {}).get(domain)
    if not expected or any(expected.get(key) != operation.get(key) for key in
                           ('operationId', 'ownerId', 'ownerPid', 'sourceId', 'versionId', 'sourceSha256')):
        raise ValueError('Managed source operation no longer owns this publication.')
    assert_source_operation(record, domain, expected)
    return domain

def save_registry_state(root, supplied, entry):
    root = Path(root)
    state = root / ".editorlm/state"
    target = state / "source-registry.json"
    source = entry["relativePath"]
    with registry_lock(root):
        previous = target.read_bytes().decode("utf-8") if target.exists() else None
        recovery = " Preserve .editorlm/state/source-registry.json. Check and restore .editorlm/state/source-registry.json.bak if valid; if no valid backup exists, request recovery assistance. Do not reset the registry automatically."
        try:
            current = validate_source_registry(json.loads(previous)) if previous is not None else empty_source_registry()
        except json.JSONDecodeError as error:
            raise ValueError("Source registry JSON is damaged." + recovery) from error
        incoming = supplied["sources"][source]
        current_record = current['sources'].get(source)
        if current_record is None:
            raise ValueError('Source is no longer registered; stale processing cannot restore it.')
        operation_domain = processor_operation(current_record, incoming)
        assert_source_revision(current_record, source_revision(incoming))
        actual_source = file_fingerprint(existing_project_path(root, source))
        if actual_source != current_record['sourceSha256']:
            raise ValueError('Source changed during processing; wait for local registration before processing its new version.')
        publishes_canonical = entry.get("outcome") == "processed" or entry.get("operation") == "ocr-canonical-publication"
        # Processor-owned fields only. Identity, history, approvals, navigation
        # and other owners' data come from the current locked record.
        record = deepcopy(current_record)
        for key in ('format', 'lastProcessed', 'lastAttempt', 'ocrPending'):
            if key in incoming:
                record[key] = deepcopy(incoming[key])
        if entry.get("outcome") == "processed":
            record.pop("ocrPending", None)
        record["sourceSha256"] = actual_source
        invalidate_summary_requirement(record)
        expected = (incoming.get("lastProcessed") or {}).get("sourceSha256") if publishes_canonical else (incoming.get("ocrPending") or {}).get("sourceFingerprint")
        if entry.get("outcome") != "failed" and expected and expected != record["sourceSha256"]:
            raise ValueError("Source changed during processing; canonical output was not registered as current.")
        processed = record.get("lastProcessed")
        if publishes_canonical and processed:
            processed["sourceSha256"] = record["sourceSha256"]
            canonical_path = processed.get("parsedTextPath") or (source if record.get("format") in ("markdown", "text", "code") and processed.get("canonicalTextSha256") else None)
            canonical = existing_project_path(root, canonical_path) if canonical_path else None
            processed["canonicalTextSha256"] = file_fingerprint(canonical) if canonical else None
            if processed.get("locationMapPath"):
                map_path = root / processed["locationMapPath"]
                location_map = json.loads(map_path.read_text(encoding="utf-8"))
                location_map["sourceSha256"] = record["sourceSha256"]
                location_map["canonicalTextSha256"] = processed["canonicalTextSha256"]
                atomic_json(map_path, location_map)
                processed["locationMapSha256"] = file_fingerprint(map_path)
                if record.get('format') == 'pdf' and location_map.get('pdfInventory', {}).get('inventoryVersion') == 3:
                    processed['pdfInventoryVersion'] = 3
                    pages = [page for page in location_map['pdfInventory']['pages'] if page['appearanceRequired']]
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
            expected_version = dict(source_revision(record), canonicalTextSha256=processed["canonicalTextSha256"])
            if navigation and navigation.get("version") != expected_version:
                navigation["complete"] = False
                navigation["stale"] = True
            for summary in (navigation or {}).get("contextSummaries", {}).values():
                if summary.get("version") != expected_version:
                    summary["complete"] = False
                    summary["stale"] = True
        if publishes_canonical:
            reconcile_relocation_recovery(root, source, record)
        previous_publication = current_record.get('lastProcessed') or {}
        next_publication = record.get('lastProcessed') or {}
        # A language correction is a new canonical publication even when OCR
        # returns identical bytes. Compare locked committed evidence, so repeat
        # status writes and the final OCR commit cannot increment it twice.
        renew_revision = bool(publishes_canonical
            and previous_publication.get('sourceSha256') == actual_source
            and previous_publication.get('canonicalTextSha256')
            and previous_publication.get('ocrLanguages') and next_publication.get('ocrLanguages')
            and previous_publication['ocrLanguages'] != next_publication['ocrLanguages'])
        synchronize_published_source_state(root, source, record, renew_revision=renew_revision)
        if operation_domain:
            # Only this owner's committed publication can advance its fence.
            record['activeOperations'][operation_domain].update(source_revision(record))
        current["sources"][source] = record
        current["updatedAt"] = entry["at"]
        validate_source_registry(current)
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
