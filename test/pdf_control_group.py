"""Repeat both publications using the frozen, synthetic desktop acceptance group.

Pass the private build's pdf-controls.zip and optionally the installed tools
directory. No real project, provider, network, PDF author or file path is needed.
"""
import argparse
from collections import Counter
from contextlib import redirect_stdout
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unicodedata
from unittest.mock import patch
import zipfile

GROUP_SHA256 = 'fbfcd7de4f610f534928f0e3a7e0f696f30754122e089b95235cb32ea78b6e92'


def load_tool(tools, name):
    spec = importlib.util.spec_from_file_location(name, tools / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def publish(document, route, direct, ocr):
    from source_state import empty_source_registry, create_source_lifecycle
    with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()):
        root = Path(folder).resolve()
        rel = 'sources/input.pdf'
        original = root / rel
        original.parent.mkdir()
        original.write_bytes(document)
        digest = hashlib.sha256(document).hexdigest()
        record = dict(create_source_lifecycle(digest), sourceSha256=digest, format='pdf')
        registry = dict(empty_source_registry(), sources={rel: record})
        state = root / '.editorlm/state/source-registry.json'
        state.parent.mkdir(parents=True)
        state.write_text(json.dumps(registry), encoding='utf-8')
        if route == 'direct':
            with patch.object(sys, 'argv', ['extract-source.py', '--project-root', str(root), '--source', rel]):
                direct.main()
        else:
            with patch.object(ocr.azure_ocr, 'prepare', side_effect=AssertionError('Unexpected OCR')) as provider:
                ocr.process_ocr(root, rel, original, registry)
                provider.assert_not_called()
        current = json.loads(state.read_bytes())['sources'][rel]['lastProcessed']
        mapping = json.loads((root / current['locationMapPath']).read_bytes())
        published = (root / current['parsedTextPath']).read_bytes()
        assert original.read_bytes() == document and mapping['sourceSha256'] == digest
        assert hashlib.sha256(published).hexdigest() == mapping['canonicalTextSha256'] == current['canonicalTextSha256']
        lines = published.decode('utf-8').splitlines()
        pages = {}
        for entry in mapping['entries']:
            if entry['kind'] == 'pdf-appearance-review':
                continue
            n = entry['pageNumber']
            assert n not in pages and entry['sourceLocation'] == f'page[{n}]'
            start, end = entry['parsedTextLineStart'], entry['parsedTextLineEnd']
            assert 1 <= start <= end <= len(lines)
            pages[n] = (lines[start-1:end], entry['pdfTextExtraction'])
        assert set(pages) == set(range(1, mapping['pageCount']+1))
        return pages


def associations(lines, meta):
    for table in meta.get('tables', []):
        cells = table['cells']
        texts = []
        for cell in cells:
            line = lines[cell['line']-1].encode('utf-16-le')
            start = 2*(cell['startColumn']-1)
            end = start + 2*cell['length']
            assert 0 <= start < end <= len(line)
            texts.append(line[start:end].decode('utf-16-le'))
        for i, cell in enumerate(cells):
            if cell['role'] == 'value':
                assert not cell.get('reason')
                yield dict(row=cell['row'], column=cell['column'], value=texts[i],
                           header=[texts[j] for j in cell['headers']],
                           label=texts[cell['rowHeader']] if 'rowHeader' in cell else None, unit=cell.get('unit'))


def normalized(text):
    return ''.join(c for c in unicodedata.normalize('NFC', text)
                   if not c.isspace() and unicodedata.category(c) != 'Cf')


def check(case, pages, total):
    kind, expected = case['kind'], case['expected']
    assert len(pages) == case['pages']
    for n, (lines, meta) in pages.items():
        text = '\n'.join(lines)
        warnings = {w['reason'] for w in meta.get('warnings', [])}
        hits = list(associations(lines, meta))
        if kind == 'ambiguous':
            assert expected['reason'] in warnings
            disallowed = {'crossing': ('33', '.15'), 'unit': ('19%',), 'missing-label': ('-12.5', '7.62')}
            fragments = disallowed.get(expected['problem'], ())
            if expected['problem'] in ('duplicate', 'overlap'):
                assert not hits
            else:
                assert fragments and all(part not in hit['value'] for hit in hits for part in fragments)
            total['flagged'] += 1
            continue
        assert not warnings, (case['file'], n, warnings)
        if kind == 'marks':
            assert all(sentence in text for sentence in expected)
            total['pointed'] += len(expected)
        elif kind == 'table':
            order = lambda cell: (cell['row'], cell['column'])
            assert sorted(hits, key=order) == sorted(expected, key=order)
            total['cells'] += len(hits)
        else:
            ref = expected[n-1]
            assert ref['title'] in text and ref['serial'] in text and ref['extra'] in text
            assert normalized(ref['title']) in normalized(text)
            total['english' if ref['english'] else 'hebrew'] += 1
            if ref['columns']:
                offsets = [text.index(item) for group in ref['columns'] for item in group]
                assert offsets == sorted(offsets)
                total['columns'] += 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('group', type=Path)
    parser.add_argument('--tools', type=Path, default=Path(__file__).resolve().parents[1] / 'resources/project-shell/tools')
    args = parser.parse_args()
    if not __debug__ or hashlib.sha256(args.group.read_bytes()).hexdigest() != GROUP_SHA256:
        raise ValueError('Expected the frozen reference group and enabled assertions')
    tools = args.tools.resolve(strict=True)
    sys.path.insert(0, str(tools))
    direct, ocr = load_tool(tools, 'extract-source'), load_tool(tools, 'ocr-source')
    for name in ('pdf_reader', 'pdf_text', 'pdf_tables'):
        assert Path(importlib.import_module(name).__file__).resolve().parent == tools
    with zipfile.ZipFile(args.group) as archive:
        cases = json.loads(archive.read('expected.json'))
        assert len(cases) == 49 and len(set(c['file'] for c in cases)) == len(cases)
        for route in ('auto', 'direct'):
            total = Counter()
            for case in cases:
                source = archive.read(case['file'])
                assert hashlib.sha256(source).hexdigest() == case['sha256']
                try:
                    check(case, publish(source, route, direct, ocr), total)
                except Exception as exc:
                    raise RuntimeError((route, case['file'], case['producer'])) from exc
            print('PDF_REFERENCE', route, json.dumps(total))
            assert total == dict(hebrew=200, english=52, columns=20, cells=120, pointed=24, flagged=20)


if __name__ == '__main__':
    main()
