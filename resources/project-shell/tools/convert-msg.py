#!/usr/bin/env python3
"""Queued MSG conversion into normal Markdown/attachment sources, retaining the original."""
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

from project_layout import existing_project_path, local_io_root, require_evidence_source
from registry_state import atomic_json, file_fingerprint, read_registry_file, registry_lock
from runtime_guard import verify_managed_runtime
from source_state import assert_source_operation

MAX_BYTES = 128 * 1024 * 1024


class ConversionError(RuntimeError):
    pass


def fail(code):
    raise ConversionError(code + ': MSG conversion stopped; original and existing files are preserved.')


def regular(path):
    return path.is_file() and not path.is_symlink() and path.resolve() == path


def directory(root, relative):
    current = root
    for name in relative.split('/'):
        current = current / name
        current.mkdir(exist_ok=True)
        if current.is_symlink() or current.resolve() != current or not current.is_dir():
            fail('msg_conversion_invalid')
    return current


def check_owner(root, source, expected):
    registry = read_registry_file(root / '.editorlm/state/source-registry.json')
    record = registry['sources'].get(source)
    if source in registry['unresolvedIdentities'] or not record:
        fail('msg_conversion_changed')
    assert_source_operation(record, 'extraction', expected)


def inventory(folder, partial=False):
    if folder.is_symlink() or not folder.is_dir() or folder.resolve() != folder:
        fail('msg_conversion_invalid')
    result, total = {}, 0
    for item in folder.rglob('*'):
        if item.is_symlink() or item.resolve() != item:
            fail('msg_conversion_invalid')
        relative = item.relative_to(folder).as_posix()
        if item.is_dir():
            if relative != 'attachments': fail('msg_conversion_invalid')
            continue
        if not regular(item) or (relative != 'email.md' and not relative.startswith('attachments/')):
            fail('msg_conversion_invalid')
        total += item.stat().st_size
        if len(result) >= 257 or total > MAX_BYTES: fail('msg_conversion_invalid')
        result[relative] = file_fingerprint(item)
    if not partial and ('email.md' not in result or not (folder / 'email.md').read_text(encoding='utf-8').strip()):
        fail('msg_conversion_invalid')
    return result


def convert_copy(snapshot, target, original_name):
    node = os.environ.get('EDITORLM_NODE_EXECUTABLE')
    tool = Path(__file__).with_name('msg-converter.cjs')
    if not node or not Path(node).is_file() or not regular(tool): fail('msg_converter_missing')
    try:
        result = subprocess.run([node, str(tool), str(snapshot), str(target), original_name],
                                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=90,
                                env={**os.environ, 'ELECTRON_RUN_AS_NODE': '1'}, check=False)
    except subprocess.TimeoutExpired:
        fail('msg_conversion_timeout')
    if result.returncode: fail('msg_conversion_invalid')


def convert(root, source, operation, converter=convert_copy):
    root = local_io_root(Path(root).resolve())
    source = require_evidence_source(root, source)
    if Path(source).suffix.lower() != '.msg' or sum(p.lower().endswith('.msg-export') for p in Path(source).parts) >= 5:
        fail('msg_conversion_invalid')
    original = existing_project_path(root, source)
    if not regular(original) or (root / source).resolve() != root / source or not 0 < original.stat().st_size <= MAX_BYTES:
        fail('msg_conversion_invalid')
    check_owner(root, source, operation)
    before = file_fingerprint(original)
    if before != operation['sourceSha256']: fail('msg_conversion_changed')
    output_source = source[:-4] + '.msg-export'
    output = root / output_source
    key = hashlib.sha256(json.dumps([source, operation['sourceId'], operation['versionId'], before]).encode()).hexdigest()
    archive_relative = '.editorlm/excluded/msg-originals/' + key
    archive_dir = directory(root, archive_relative)
    archived = archive_dir / 'original.msg'
    receipt_path = archive_dir / 'conversion.json'
    temp_root = directory(root, '.editorlm/tmp/msg-conversion')
    with tempfile.TemporaryDirectory(dir=temp_root, prefix='msg-', ignore_cleanup_errors=True) as temporary:
        temporary = Path(temporary)
        snapshot = temporary / 'original.msg'
        shutil.copyfile(original, snapshot)
        if file_fingerprint(snapshot) != before: fail('msg_conversion_changed')
        prior = None
        if receipt_path.exists() or receipt_path.is_symlink():
            if not regular(receipt_path): fail('msg_conversion_archive_changed')
            prior = json.loads(receipt_path.read_text(encoding='utf-8'))
            if (prior.get('source') != source or prior.get('sourceSha256') != before
                    or prior.get('sourceId') != operation['sourceId'] or prior.get('versionId') != operation['versionId']
                    or prior.get('output') != output_source or prior.get('archive') != archive_relative + '/original.msg'):
                fail('msg_conversion_archive_changed')
        present = None
        if output.exists() or output.is_symlink():
            if not prior or not isinstance(prior.get('files'), dict): fail('msg_conversion_conflict')
            present = inventory(output, partial=True)
            if any(prior['files'].get(name) != digest for name, digest in present.items()): fail('msg_conversion_conflict')
        if prior and present == prior['files']:
            converted = output
        else:
            converted = temporary / 'export'
            converter(snapshot, converted, Path(source).name)
        files = inventory(converted)
        if prior and files != prior['files']: fail('msg_conversion_archive_changed')
        receipt = dict(schemaVersion=1, source=source, sourceId=operation['sourceId'], versionId=operation['versionId'],
                       sourceSha256=before, output=output_source, files=files,
                       archive=archive_relative + '/original.msg', converter='EditorLM Email Reader')
        with registry_lock(root):
            check_owner(root, source, operation)
            if existing_project_path(root, source) != original or file_fingerprint(original) != before:
                fail('msg_conversion_changed')
            for candidate in original.parent.iterdir():
                if unicodedata.normalize('NFC', candidate.name).casefold() == unicodedata.normalize('NFC', output.name).casefold() and candidate != output:
                    fail('msg_conversion_conflict')
            if output.exists() or output.is_symlink():
                if not prior or inventory(output, partial=True) != present: fail('msg_conversion_conflict')
            if archived.exists() or archived.is_symlink():
                if not regular(archived) or file_fingerprint(archived) != before: fail('msg_conversion_archive_changed')
            else:
                os.link(snapshot, archived)
            atomic_json(receipt_path, receipt)
            if converted != output:
                # mkdir is no-clobber; link each checked file under the registry
                # lock so watchers never register a half-published conversion.
                if present is None: output.mkdir()
                attachment_dir = output / 'attachments'
                if not attachment_dir.exists(): attachment_dir.mkdir()
                for relative in files:
                    if relative not in (present or {}): os.link(converted / relative, output / relative)
            if inventory(output) != files or file_fingerprint(archived) != before:
                fail('msg_conversion_archive_changed')
            if file_fingerprint(original) != before: fail('msg_conversion_changed')
            original.unlink()  # The full original is verified in the protected archive.
        return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project-root', required=True)
    parser.add_argument('--source', required=True)
    args = parser.parse_args()
    verify_managed_runtime()
    owner = json.loads(os.environ['EDITORLM_SOURCE_OPERATION'])
    if owner.get('domain') != 'extraction': fail('msg_conversion_invalid')
    print(json.dumps(convert(args.project_root, args.source, owner['operation']), ensure_ascii=True))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
