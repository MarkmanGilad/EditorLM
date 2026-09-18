"""Controlled existing-Calc experiment; writes only to the supplied test directory."""
import hashlib
import io
import json
import os
from pathlib import Path
import runpy
import sys
import time
import uuid
import zipfile
from lxml import etree as XML

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'))
from office_renderer import SpreadsheetRenderer
from xlsx_source_probe import build_fixture


def main(directory):
    directory = Path(directory).resolve(); directory.mkdir(parents=True, exist_ok=True)
    (directory/'sources').mkdir(exist_ok=True)
    source = build_fixture(directory/'sources')
    with zipfile.ZipFile(source) as archive:
        files = {n: archive.read(n) for n in archive.namelist()}
    ns = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
    root = XML.fromstring(files['xl/worksheets/sheet1.xml'])
    root.find('.//' + ns + 'c[@r="E2"]/' + ns + 'v').text = '0.875'
    files['xl/worksheets/sheet1.xml'] = XML.tostring(root)
    with zipfile.ZipFile(source, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items(): archive.writestr(name, content)
    original = source.read_bytes()
    state_directory = directory/'.editorlm/state'; state_directory.mkdir(parents=True, exist_ok=True)
    (state_directory/'project-settings.json').write_text('{"layoutVersion":2}', encoding='utf-8')
    registry = state_directory/'source-registry.json'
    registry.write_text(json.dumps({'schemaVersion': 1, 'sources': {'sources/fixture.xlsx': {'sourceSha256': hashlib.sha256(original).hexdigest()}}}), encoding='utf-8')
    registry_before = registry.read_bytes()
    render = runpy.run_path(str(Path(__file__).resolve().parents[1]/'resources/project-shell/tools/render-source-page.py'))['execute']
    start = time.monotonic()
    first = render(directory, {'source': 'sources/fixture.xlsx', 'page': 1}, uuid.uuid4().hex, os.getpid())['images'][0]
    pdf_path = directory/first['derivative']['path']
    result = json.loads((pdf_path.parent/'office.json').read_text(encoding='utf-8'))
    result['path'] = str(pdf_path)
    result['viewMetadata'] = first
    result['elapsedMs'] = round((time.monotonic() - start) * 1000)
    result['originalUnchanged'] = source.read_bytes() == original
    from pypdf import PdfReader
    result['pageText'] = [page.extract_text() for page in PdfReader(result['path']).pages]
    result['images'] = []
    for page in range(1, len(result['pages']) + 1):
        image = first if page == 1 else render(directory, {'source': 'sources/fixture.xlsx', 'page': page}, uuid.uuid4().hex, os.getpid())['images'][0]
        assert image['origin'] == 'calc_derivative' and image['unitKind'] == 'calc-page'
        assert image['derivative'] == first['derivative']
        result['images'].append(str(directory/image['imagePath']))
    assert result['originalUnchanged']
    assert registry.read_bytes() == registry_before
    result['registryUnchanged'] = True
    assert any('0.875' in text for text in result['pageText']), result['pageText']
    # B1 blocks the normal visual overflow of A1. Preserve this limitation;
    # the derivative is not a replacement for canonical stored cell text.
    assert any('HIDDEN EV' in text and '99' in text for text in result['pageText']), result['pageText']
    result['limitations'] = ['Hidden-sheet A1 text is visibly clipped by the occupied neighbouring cell; use original cell text for full wording.']
    (directory / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'pages': len(result['pages']), 'elapsedMs': result['elapsedMs'], 'images': result['images'], 'pageText': result['pageText']}, ensure_ascii=False))


if __name__ == '__main__': main(sys.argv[1])
