"""Render a controlled physical PDF with the active source viewer; no OCR/provider."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import sys
import uuid

from pdf_visual_probe import build_fixture


def main(directory):
    root = Path(directory).resolve()
    root.mkdir(parents=True, exist_ok=False)
    source = build_fixture(root/'sources')
    original = source.read_bytes(); digest = hashlib.sha256(original).hexdigest()
    state = root/'.editorlm/state'; state.mkdir(parents=True)
    (state/'project-settings.json').write_text('{"layoutVersion":2}', encoding='utf-8')
    registry = state/'source-registry.json'
    registry.write_text(json.dumps({'schemaVersion': 1, 'sources': {
        'sources/mixed.pdf': {'format': 'pdf', 'sourceSha256': digest}}}), encoding='utf-8')
    before = registry.read_bytes()
    tools = Path(__file__).resolve().parents[1]/'resources/project-shell/tools'
    sys.path.insert(0, str(tools))
    render = runpy.run_path(str(tools/'render-source-page.py'))['execute']
    images = []
    for page in (1, 2, 3):
        result = render(root, {'source': 'sources/mixed.pdf', 'page': page, 'mode': 'current',
            'source_sha256': digest}, uuid.uuid4().hex, os.getpid())
        images.extend(result['images'])
    crop = render(root, {'source': 'sources/mixed.pdf', 'page': 1, 'mode': 'current', 'source_sha256': digest,
        'crop': {'left': .05, 'top': .12, 'right': .65, 'bottom': .45}}, uuid.uuid4().hex, os.getpid())
    images.extend(crop['images'])
    sheet = render(root, {'source': 'sources/mixed.pdf', 'kind': 'sheet', 'page_start': 1, 'page_end': 3,
        'source_sha256': digest}, uuid.uuid4().hex, os.getpid())
    images.extend(sheet['images'])
    assert source.read_bytes() == original and registry.read_bytes() == before
    result = {'root': str(root), 'sourceSha256': digest, 'images': images, 'originalUnchanged': True, 'registryUnchanged': True}
    (root/'result.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps({'root': str(root), 'images': [str(root/image['imagePath']) for image in images]}))


if __name__ == '__main__': main(sys.argv[1])
