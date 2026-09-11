#!/usr/bin/env python3
"""Assemble an approved schema-3 or schema-4 selection; render only generated front matter."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import io
import traceback
import json
import os
from pathlib import Path
import tempfile
import sys

from runtime_guard import verify_managed_runtime
from project_layout import existing_project_path
from evidence_pdf import (EvidenceError, Deadline, Renderer, check, relative, validate_selection,
                          sha256, language, covers_html, target_map, index_html,
                          replace_links, verify_links, page_signature)


def safe_path(root, relative_path):
    path = root / relative_path
    check(path.resolve().is_relative_to(root), 'invalid_evidence_path')
    return path


@contextmanager
def publication_lock(path):
    # OS locks are released on hard termination; a persistent one-byte file is harmless.
    with path.open('a+b') as f:
        if f.tell() == 0:
            f.write(b'0'); f.flush()
        f.seek(0)
        try:
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise EvidenceError('evidence_output_busy')
        try:
            yield
        finally:
            f.seek(0)
            if os.name == 'nt':
                msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(f, fcntl.LOCK_UN)


def recover_interrupted_publish(project_root, output_path, manifest_path, transaction_path):
    if not transaction_path.is_file():
        return
    try:
        transaction = json.loads(transaction_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise EvidenceError('evidence_recovery_conflict') from error
    expected_output = output_path.relative_to(project_root).as_posix()
    expected_manifest = manifest_path.relative_to(project_root).as_posix()
    if (not isinstance(transaction, dict) or transaction.get("schemaVersion") != 1 or transaction.get("outputPath") != expected_output or transaction.get("manifestPath") != expected_manifest):
        raise EvidenceError('evidence_recovery_conflict')
    expected_hashes = {
        output_path: transaction.get("outputSha256"),
        manifest_path: transaction.get("manifestSha256"),
    }
    existing = [path for path in expected_hashes if path.is_file()]
    for path in existing:
        expected_hash = expected_hashes[path]
        if not isinstance(expected_hash, str) or sha256(path) != expected_hash:
            raise EvidenceError('evidence_recovery_conflict')
    if len(existing) == 1:
        existing[0].unlink()
    transaction_path.unlink()



def snapshot_sources(root, groups, directory, registry, deadline):
    from pypdf import PdfReader
    import re
    sources = {}
    for group in groups:
        seen = set()
        for item in group['pages']:
            name = item['sourcePath']
            if name not in sources:
                record = registry['sources'].get(name)
                check(isinstance(record, dict), 'evidence_source_unregistered')
                fingerprint = record.get('sourceSha256')
                check(isinstance(fingerprint, str) and re.fullmatch(r'[a-f0-9]{64}', fingerprint), 'evidence_source_hash_missing')
                try:
                    original = existing_project_path(root, name)
                except (OSError, ValueError):
                    raise EvidenceError('invalid_evidence_path')
                check(original.is_relative_to((root / 'sources').resolve()), 'invalid_evidence_path')
                check(original.relative_to((root / 'sources').resolve()).parts[0].lower() not in
                      ('starter', 'examples', 'templates', 'excluded'), 'invalid_evidence_path')
                snapshot = io.BytesIO()
                digest = hashlib.sha256()
                with original.open('rb') as inp:
                    for block in iter(lambda: inp.read(1024 * 1024), b''):
                        deadline.check(); digest.update(block); snapshot.write(block)
                check(digest.hexdigest() == fingerprint, 'evidence_source_changed')
                try:
                    snapshot.seek(0)
                    reader = PdfReader(snapshot)
                    check(not reader.is_encrypted, 'encrypted_evidence_pdf')
                except EvidenceError:
                    raise
                except Exception:
                    raise EvidenceError('invalid_evidence_source')
                title = record.get('displayName') or record.get('name') or Path(name).name
                sources[name] = {'path': original, 'reader': reader, 'sha256': fingerprint,
                                 'title': title if isinstance(title, str) else Path(name).name}
            identity = (sources[name]['path'], item['pageNumber'])
            check(identity not in seen, 'duplicate_evidence_page')
            seen.add(identity)
            check(item['pageNumber'] <= len(sources[name]['reader'].pages), 'invalid_evidence_page')
    return sources


def write_failure_log(root, selection_relative):
    # Local diagnostics only: never include traceback or arbitrary text in MCP errors.
    try:
        name = hashlib.sha256(selection_relative.encode()).hexdigest()[:16]
        try:
            selection = json.loads(safe_path(root, selection_relative).read_text(encoding='utf-8'))
            output = relative(selection['outputPath'], 'work', '.pdf')
            name = hashlib.sha256(output.encode()).hexdigest()[:16]
        except Exception:
            pass
        log = safe_path(root, f'.editorlm/tmp/evidence-publish/{name}.log')
        log.parent.mkdir(parents=True, exist_ok=True)
        with log.open('w', encoding='utf-8') as stream:
            stream.write(datetime.now(timezone.utc).isoformat() + '\n' + traceback.format_exc() + '\n')
    except Exception:
        pass  # Diagnostics must not replace the original failure.


def build(root, selection_relative):
    try:
        return _build(root, selection_relative)
    except EvidenceError as error:
        if error.code in ('evidence_pdf_failed', 'evidence_publish_failed', 'evidence_recovery_conflict', 'evidence_render_failed'):
            write_failure_log(root, selection_relative)
        raise
    except Exception:
        write_failure_log(root, selection_relative)
        raise EvidenceError('evidence_pdf_failed') from None


def _build(root, selection_relative):
    try:
        verify_managed_runtime(require_configured=True)
    except RuntimeError:
        raise EvidenceError('wrong_runtime') from None
    selection_relative = relative(selection_relative, '.editorlm', '.json')
    check(selection_relative.startswith('.editorlm/tmp/'), 'invalid_evidence_path')
    selection_bytes = safe_path(root, selection_relative).read_bytes()
    selection = json.loads(selection_bytes.decode('utf-8'))
    groups = validate_selection(selection)
    output = safe_path(root, selection['outputPath'])
    output_id = hashlib.sha256(selection['outputPath'].encode()).hexdigest()[:16]
    manifest_path = safe_path(root, f'.editorlm/knowledge/evidence/{output_id}.manifest.json')
    transaction_path = safe_path(root, f'.editorlm/tmp/evidence-publish/{output_id}.json')
    lock_path = safe_path(root, f'.editorlm/tmp/evidence-publish/{output_id}.lock')
    transaction_path.parent.mkdir(parents=True, exist_ok=True)
    with publication_lock(lock_path):
        recover_interrupted_publish(root, output, manifest_path, transaction_path)
        check(not output.exists() and not manifest_path.exists(), 'evidence_output_exists')
        output.parent.mkdir(parents=True, exist_ok=True)
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        deadline = Deadline()
        renderer = None
        with tempfile.TemporaryDirectory(prefix='evidence-run-', dir=safe_path(root, '.editorlm/tmp'), ignore_cleanup_errors=True) as run:
            directory = Path(run)
            try:
                registry = json.loads(safe_path(root, '.editorlm/state/source-registry.json').read_text(encoding='utf-8'))
                check(isinstance(registry, dict) and registry.get('schemaVersion') == 1 and isinstance(registry.get('sources'), dict), 'evidence_source_unregistered')
                sources = snapshot_sources(root, groups, directory, registry, deadline)
                if 'sections' in selection or 'index' in selection:
                    renderer = Renderer(directory, deadline)
                result = assemble(root, selection, groups, sources, directory, renderer, deadline)
                pdf, pages, sections, index, outlines = result
                current = json.loads(safe_path(root, '.editorlm/state/source-registry.json').read_text(encoding='utf-8'))
                for name, source in sources.items():
                    deadline.check()
                    check(sha256(source['path'], deadline) == source['sha256'], 'evidence_source_changed')
                    check(current.get('sources', {}).get(name, {}).get('sourceSha256') == source['sha256'], 'evidence_source_changed')
                deadline.check()
                manifest = {'schemaVersion': selection['schemaVersion'], 'createdAt': datetime.now(timezone.utc).isoformat(),
                    'selectionPath': selection_relative, 'selectionSha256': hashlib.sha256(selection_bytes).hexdigest(),
                    'outputPath': selection['outputPath'], 'outputSha256': sha256(pdf, deadline),
                    'copyMethod': 'generated-front-matter-and-original-pdf-page-objects',
                    'byteIdenticalToSources': False, 'cryptographicSignatureValidityPreserved': False,
                    'pages': pages, 'outlines': outlines,
                    'verification': {'pageOrder': 'passed', 'links': 'passed' if index else 'not_requested',
                                     'outlines': 'passed', 'visualReview': 'not_performed'}}
                if sections:
                    manifest['sections'] = sections
                if index:
                    manifest['index'] = index
                if renderer:
                    manifest['renderer'] = {'name': 'LibreOffice', 'version': renderer.version, 'versionStatus': renderer.version_status}
                publish(root, pdf, output, manifest_path, transaction_path, manifest, directory, deadline)
                return {'outputPath': selection['outputPath'], 'manifestPath': manifest_path.relative_to(root).as_posix(),
                        'pageCount': len(pages), 'verification': manifest['verification'],
                        **({'renderer': manifest['renderer']} if renderer else {})}
            except EvidenceError as error:
                if renderer and error.version is None:
                    error.version, error.version_status = renderer.version, renderer.version_status
                raise
            except Exception as error:
                raise EvidenceError('evidence_pdf_failed', renderer.version if renderer else None,
                                    renderer.version_status if renderer else None) from error


def assemble(root, selection, groups, sources, directory, renderer, deadline):
    from pypdf import PdfReader, PdfWriter
    covers, cover_counts = {}, {}
    lang = language(root) if renderer else 'English'
    modern = selection['schemaVersion'] == 4
    if modern:
        cover_counts = {g['id']: 1 for g in groups}
        count, index_reader, passes = 1, None, []
        for _ in range(6):
            deadline.check()
            targets = target_map(groups, cover_counts, count)
            targets['toc'] = 1
            cover_inputs = covers_html(groups, directory, lang, targets)
            index_input = directory / 'index.html'
            index_input.write_text(index_html(selection['index']['title'], groups, targets, sources, lang), encoding='utf-8')
            rendered = renderer.render([index_input, *cover_inputs])
            index_reader = PdfReader(rendered[0])
            covers = {g['id']: PdfReader(p) for g, p in zip(groups, rendered[1:])}
            actual_covers = {key: len(reader.pages) for key, reader in covers.items()}
            actual = len(index_reader.pages)
            passes.append({'pageCount': actual, 'usedPageCount': count, 'coverCounts': actual_covers})
            if actual == count and actual_covers == cover_counts:
                break
            count, cover_counts = actual, actual_covers
        else:
            renderer.fail('evidence_pagination_unstable')
    else:
        if 'sections' in selection:
            rendered = renderer.render(covers_html(groups, directory, lang))
            covers = {g['id']: PdfReader(p) for g, p in zip(groups, rendered)}
            cover_counts = {key: len(reader.pages) for key, reader in covers.items()}
        count, index_reader, passes = 0, None, []
        targets = target_map(groups, cover_counts, count)
        if 'index' in selection:
            for _ in range(4):
                deadline.check()
                targets = target_map(groups, cover_counts, count)
                source = directory / 'index.html'
                source.write_text(index_html(selection['index']['title'], groups, targets, sources, lang), encoding='utf-8')
                index_reader = PdfReader(renderer.render([source])[0])
                actual = len(index_reader.pages)
                passes.append({'pageCount': actual, 'usedPageCount': count})
                if actual == count:
                    break
                count = actual
            else:
                renderer.fail('evidence_pagination_unstable')
    writer = PdfWriter()
    pages, sections, outlines, signatures = [], [], [], []
    def append(page, record):
        deadline.check()
        writer.add_page(page)
        signatures.append(page_signature(page))
        pages.append({**record, 'outputPage': len(pages) + 1})
    if index_reader:
        for page in index_reader.pages:
            append(page, {'type': 'index'})
    for group in groups:
        sid = group['id']
        start = len(pages) + 1
        if sid in covers:
            for page in covers[sid].pages:
                append(page, {'type': 'cover', 'sectionId': sid, 'sectionTitle': group['title']})
            writer.add_outline_item(group['title'], start - 1)
            outlines.append({'sectionId': sid, 'title': group['title'], 'outputPage': start})
        for n, item in enumerate(group['pages'], 1):
            check(targets[f'{sid}/{n}'] == len(pages) + 1, 'evidence_page_order_invalid')
            source = sources[item['sourcePath']]
            record = {'type': 'source', 'sourcePath': item['sourcePath'], 'sourceSha256': source['sha256'],
                      'sourcePage': item['pageNumber'], 'reason': item['reason'], 'occurrence': n}
            if 'sections' in selection:
                record.update(sectionId=sid, sectionTitle=group['title'])
            append(source['reader'].pages[item['pageNumber'] - 1], record)
        if sid in covers:
            sections.append({'id': sid, 'title': group['title'], 'summary': group['summary'],
                             'outputPageStart': start, 'outputPageEnd': len(pages),
                             'coverPageStart': start, 'coverPageEnd': start + cover_counts[sid] - 1,
                             'sourcePageCount': len(group['pages'])})
            if modern:
                sections[-1]['documents'] = [{**doc,
                    'sourcePath': group['pages'][doc['firstOccurrence']-1]['sourcePath'],
                    'sourcePages': [p['pageNumber'] for p in group['pages'][doc['firstOccurrence']-1:doc['lastOccurrence']]],
                    'outputPageStart': targets[f'{sid}/{doc["firstOccurrence"]}'],
                    'outputPageEnd': targets[f'{sid}/{doc["lastOccurrence"]}']}
                    for doc in group['documents']]
    navigation_pages = [p['outputPage'] for p in pages if p['type'] in ('index', 'cover')] if modern else None
    link_targets = targets
    if modern:
        needed = {'toc'} | {f'{g["id"]}/0' for g in groups} | {f'{g["id"]}/{d["firstOccurrence"]}' for g in groups for d in g['documents']}
        link_targets = {key: targets[key] for key in needed}
    annotations = (replace_links(writer, count, link_targets, navigation_pages) if modern else replace_links(writer, count, targets)) if index_reader else {}
    pdf = directory / 'packet.pdf'
    writer.write(pdf)
    reader = PdfReader(pdf)
    check(len(reader.pages) == len(pages), 'evidence_page_order_invalid')
    for page, signature in zip(reader.pages, signatures):
        deadline.check()
        check(page_signature(page) == signature, 'evidence_page_order_invalid')
    if index_reader:
        if modern:
            verify_links(reader, count, link_targets, annotations, navigation_pages)
        else:
            verify_links(reader, count, targets, annotations)
    destinations = reader.outline
    check(len(destinations) == len(outlines), 'evidence_link_invalid')
    for dest, record in zip(destinations, outlines):
        check(reader.get_destination_page_number(dest) == record['outputPage'] - 1 and
              str(dest.get('/Title')) == record['title'], 'evidence_link_invalid')
    index = None
    if index_reader:
        entries = []
        for group in groups:
            sid = group['id']
            for n in (dict.fromkeys([0] + [d['firstOccurrence'] for d in group['documents']]) if modern else ([0] if sid in covers else []) + list(range(1, len(group['pages']) + 1))):
                key = f'{sid}/{n}'
                entry = {'targetId': key, 'sectionId': sid, 'occurrence': n, 'outputPage': targets[key],
                         'annotations': annotations[key]}
                if n:
                    item = group['pages'][n - 1]
                    entry.update(sourcePath=item['sourcePath'], sourcePage=item['pageNumber'])
                entries.append(entry)
        if modern:
            entries.append({'targetId': 'toc', 'outputPage': 1, 'annotations': annotations['toc']})
        index = {'title': selection['index']['title'], 'outputPageStart': 1, 'outputPageEnd': count,
                 'passes': passes, 'entries': entries, 'verification': 'passed'}
    return pdf, pages, sections, index, outlines


def publish_file(source, target):
    """Exclusive publication even where hard links are unsupported."""
    try:
        os.link(source, target)
        return
    except FileExistsError:
        raise
    except OSError:
        pass
    # Never overwrite a concurrent writer. A crash during copying leaves a
    # hash-mismatching recovery marker/output, requiring inspection, not deletion.
    with target.open('xb') as out:
        with source.open('rb') as inp:
            for block in iter(lambda: inp.read(1024 * 1024), b''):
                out.write(block)
        out.flush()
        os.fsync(out.fileno())
    check(sha256(target) == sha256(source), 'evidence_publish_failed')


def publish(root, pdf, output, manifest_path, transaction_path, manifest, directory, deadline):
    temporary_manifest = directory / 'manifest.json'
    temporary_manifest.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    check(json.loads(temporary_manifest.read_text(encoding='utf-8')) == manifest, 'evidence_publish_failed')
    transaction = {'schemaVersion': 1, 'outputPath': output.relative_to(root).as_posix(),
                   'manifestPath': manifest_path.relative_to(root).as_posix(),
                   'outputSha256': manifest['outputSha256'], 'manifestSha256': sha256(temporary_manifest)}
    pending = directory / 'transaction.json'
    pending.write_text(json.dumps(transaction), encoding='utf-8')
    deadline.check()
    # Admit publication before the 90s deadline, then finish the transaction without
    # internal timeouts. The service still enforces its 120s outer process limit.
    try:
        publish_file(pending, transaction_path)
        publish_file(temporary_manifest, manifest_path)
        if os.environ.get('EDITORLM_TEST_MODE') == '1' and os.environ.get('EDITORLM_TEST_INTERRUPT_AFTER_MANIFEST') == '1':
            os._exit(86)
        publish_file(pdf, output)
    except Exception:
        # Recovery only removes our hash-matching orphan; never someone else's output.
        try:
            recover_interrupted_publish(root, output, manifest_path, transaction_path)
        except (OSError, EvidenceError):
            pass
        raise EvidenceError('evidence_publish_failed')
    try:
        transaction_path.unlink()
    except OSError:
        pass  # A complete hash-matching pair is safe to recover on the next invocation.


def main():
    parser = argparse.ArgumentParser(description='Build an approved EditorLM evidence packet.')
    parser.add_argument('--project-root', default='.')
    parser.add_argument('--selection', required=True)
    args = parser.parse_args()
    try:
        result = build(Path(args.project_root).resolve(), args.selection)
        print(json.dumps(result))
    except EvidenceError as error:
        print(json.dumps({'code': error.code, 'rendererVersion': error.version,
                          'versionStatus': error.version_status}), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print(json.dumps({'code': 'evidence_pdf_failed'}), file=sys.stderr)
        sys.exit(1)


if __name__ == '__main__':
    main()
