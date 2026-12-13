#!/usr/bin/env python3
"""Convert one queued DOC into the active DOCX; retain the original outside the corpus."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import unicodedata

from docx_source import inventory_docx
from office_renderer import find_soffice, office_profile_root, office_temporary_directory, run_office
from project_layout import existing_project_path, local_io_root, require_evidence_source
from registry_state import atomic_json, file_fingerprint, read_registry_file, registry_lock
from runtime_guard import verify_managed_runtime
from source_state import assert_source_operation

MAX_BYTES = 128 * 1024 * 1024


class ConversionError(RuntimeError):
    pass


def fail(code):
    messages = {
        'doc_converter_missing': 'LibreOffice is unavailable. Repair the EditorLM installation and retry DOC conversion.',
        'doc_conversion_timeout': 'DOC conversion timed out. The original was retained.',
        'doc_conversion_render_failed': 'LibreOffice could not convert this DOC. The original was retained.',
        'doc_conversion_conflict': 'The target DOCX already exists or has changed. Rename one source and retry; no existing file was overwritten.',
        'doc_conversion_invalid': 'DOC conversion did not produce a readable DOCX. The original was retained.',
        'doc_conversion_changed': 'The DOC changed during conversion. Register its current version and retry.',
        'doc_conversion_archive_changed': 'The retained DOC or conversion receipt has changed. Preserve the conversion archive and request recovery.',
    }
    raise ConversionError(code + ': ' + messages.get(code, code))


def directory(root, relative):
    """Create private directories without following a symlink/reparse point."""
    current = root
    for name in relative.split('/'):
        current = current / name
        current.mkdir(exist_ok=True)
        if current.is_symlink() or current.resolve() != current or not current.is_dir():
            raise ConversionError('Unsafe DOC conversion directory.')
    return current


def regular(path):
    return path.is_file() and not path.is_symlink() and path.resolve() == path


def check_owner(root, source, expected):
    registry = read_registry_file(root / '.editorlm/state/source-registry.json')
    if source in registry['unresolvedIdentities']:
        raise ConversionError('Resolve the DOC source identity before conversion.')
    record = registry['sources'].get(source)
    if not record:
        raise ConversionError('DOC source is no longer registered.')
    assert_source_operation(record, 'extraction', expected)
    return record


def validate_docx(path):
    if not regular(path) or not 0 < path.stat().st_size <= MAX_BYTES:
        fail('doc_conversion_invalid')
    try:
        from docx import Document
        Document(path)
        inventory = inventory_docx(path)
        # Review gaps are retained by normal DOCX extraction; they are not
        # structural conversion failures (for example page properties).
        if not inventory['scanComplete']:
            fail('doc_conversion_invalid')
    except ConversionError:
        raise
    except Exception as error:
        raise ConversionError('doc_conversion_invalid: Converted DOCX validation failed; the original was retained.') from error


def convert_copy(source, output_dir, profile):
    # Archive and publication use same-volume hard links. Only the disposable
    # input and conversion output may cross volumes for a short Office path.
    short = office_profile_root(output_dir)
    if local_io_root(short) == local_io_root(output_dir):
        return convert_in_office(short / source.name, short, short / profile.name)
    with office_temporary_directory(short, 'doc-') as work:
        copy = work / source.name
        shutil.copyfile(source, copy)
        if file_fingerprint(copy) != file_fingerprint(source):
            fail('doc_conversion_changed')
        rendered = convert_in_office(copy, work, work / profile.name)
        result = output_dir / rendered.name
        with rendered.open('rb') as data, result.open('xb') as target:
            shutil.copyfileobj(data, target)
        if file_fingerprint(result) != file_fingerprint(rendered):
            fail('doc_conversion_invalid')
        return result


def convert_in_office(source, output_dir, profile):
    exe = find_soffice()
    if not exe:
        fail('doc_converter_missing')
    user = profile / 'user'
    user.mkdir(parents=True)
    # Private profile, macros disabled and link updates disabled before opening DOC.
    (user / 'registrymodifications.xcu').write_text('''<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>0</value></prop></item>
</oor:items>''', encoding='utf-8')
    run_office(exe, ['-env:UserInstallation=' + profile.as_uri(), '--headless', '--norestore', '--nodefault',
                    '--convert-to', 'docx:Office Open XML Text', '--outdir', str(output_dir), str(source)],
               80, fail, 'doc_conversion')
    result = output_dir / (source.stem + '.docx')
    validate_docx(result)
    return result


def convert(root, source, operation, converter=convert_copy):
    root = local_io_root(Path(root).resolve())
    source = require_evidence_source(root, source)
    if Path(source).suffix.lower() != '.doc' or Path(source).name.startswith('~$'):
        raise ConversionError('DOC conversion requires a .doc evidence source.')
    original = existing_project_path(root, source)
    # Discovery does not follow links. Keep that boundary for explicit requests too.
    if not regular(original) or (root / source).resolve() != root / source:
        raise ConversionError('DOC conversion does not accept source symlinks.')
    if not 0 < original.stat().st_size <= MAX_BYTES:
        fail('doc_conversion_invalid')
    check_owner(root, source, operation)
    before = file_fingerprint(original)
    if before != operation['sourceSha256']:
        fail('doc_conversion_changed')
    output_source = source[:-4] + '.docx'
    output = original.with_suffix('.docx')
    key = hashlib.sha256(json.dumps([source, operation['sourceId'], operation['versionId'], before]).encode()).hexdigest()
    archive_relative = '.editorlm/excluded/doc-originals/' + key
    archive_dir = directory(root, archive_relative)
    archived = archive_dir / 'original.doc'
    receipt_path = archive_dir / 'conversion.json'
    temp_root = directory(root, '.editorlm/tmp/doc-conversion')
    with office_temporary_directory(temp_root, 'doc-') as temporary:
        snapshot = temporary / 'original.doc'
        shutil.copyfile(original, snapshot)
        if file_fingerprint(snapshot) != before:
            fail('doc_conversion_changed')
        prior = None
        if receipt_path.exists() or receipt_path.is_symlink():
            if not regular(receipt_path): fail('doc_conversion_archive_changed')
            prior = json.loads(receipt_path.read_text(encoding='utf-8'))
            if (prior.get('source') != source or prior.get('sourceSha256') != before
                    or prior.get('sourceId') != operation['sourceId'] or prior.get('versionId') != operation['versionId']
                    or prior.get('output') != output_source or prior.get('archive') != archive_relative + '/original.doc'):
                fail('doc_conversion_archive_changed')
        # An interrupted publication resumes only from its own durable receipt.
        if prior and output.exists():
            if not regular(output) or file_fingerprint(output) != prior.get('outputSha256'):
                fail('doc_conversion_conflict')
            validate_docx(output)
            converted = output
        else:
            if output.exists() or output.is_symlink(): fail('doc_conversion_conflict')
            converted = converter(snapshot, temporary, temporary / 'profile')
            validate_docx(converted)
        receipt = dict(schemaVersion=1, source=source, sourceId=operation['sourceId'], versionId=operation['versionId'],
                       sourceSha256=before, output=output_source, outputSha256=file_fingerprint(converted),
                       archive=archive_relative + '/original.doc', converter='LibreOffice')
        with registry_lock(root):
            check_owner(root, source, operation)
            # All publication checks repeat after the expensive external process.
            if existing_project_path(root, source) != original or file_fingerprint(original) != before:
                fail('doc_conversion_changed')
            for candidate in original.parent.iterdir():
                if unicodedata.normalize('NFC', candidate.name).casefold() == unicodedata.normalize('NFC', output.name).casefold() and candidate != output:
                    fail('doc_conversion_conflict')
            if output.exists() or output.is_symlink():
                if not prior or not regular(output) or file_fingerprint(output) != prior['outputSha256']:
                    fail('doc_conversion_conflict')
            if archived.exists() or archived.is_symlink():
                if not regular(archived) or file_fingerprint(archived) != before:
                    fail('doc_conversion_archive_changed')
            else:
                os.link(snapshot, archived)  # Atomic, no-clobber archive on the personal disk.
            atomic_json(receipt_path, receipt)  # Recovery evidence precedes active-file publication.
            if converted != output:
                os.link(converted, output)  # Never overwrite a user's existing DOCX.
            if file_fingerprint(output) != receipt['outputSha256'] or file_fingerprint(archived) != before:
                fail('doc_conversion_archive_changed')
            if file_fingerprint(original) != before:
                fail('doc_conversion_changed')
            original.unlink()  # Only after both retained original and new source are verified.
        return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project-root', required=True)
    parser.add_argument('--source', required=True)
    args = parser.parse_args()
    verify_managed_runtime()
    owner = json.loads(os.environ['EDITORLM_SOURCE_OPERATION'])
    if owner.get('domain') != 'extraction': raise ConversionError('DOC conversion requires an extraction owner.')
    print(json.dumps(convert(Path(args.project_root), args.source, owner['operation']), ensure_ascii=True))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
