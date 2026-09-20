"""Explicit, read-only safety probe against a selected historical OCR manifest.

Usage: python -B test/repairHistoricalRouteProbe.py <project-root> <manifest-relative-path>
No artifacts or registry are written; output is counts and hashes, never source text.
"""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import sys

tools = Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'
sys.path.insert(0, str(tools))
spec = importlib.util.spec_from_file_location('route_probe', tools / 'ocr-source.py')
ocr = importlib.util.module_from_spec(spec); spec.loader.exec_module(ocr)
root = Path(sys.argv[1]).resolve()
manifest_path = ocr.existing_project_path(root, sys.argv[2])
manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
source = manifest['sourcePath']
record = copy.deepcopy(ocr.read_registry(root / '.editorlm/state/source-registry.json')['sources'][source])
assert manifest['sourceBinding'] == ocr.source_content_binding(record)
original = ocr.existing_project_path(root, source)
assert ocr.file_fingerprint(original) == manifest['sourceFingerprint'] == record['sourceSha256']
record['ocrPending'] = {'reviewQueuePath': (manifest_path.parent / 'review-queue.json').relative_to(root).as_posix()}
selected = [p for p in manifest['pages'] if p.get('ocrReviewReasons')]
assert selected
protected = [original, manifest_path, root / '.editorlm/state/source-registry.json',
             manifest_path.parent / 'review-queue.json', manifest_path.parent / 'corrections.jsonl']
protected += [ocr.existing_project_path(root, page['rawTextPath']) for page in selected]
before = [ocr.file_fingerprint(p) for p in protected]
from pypdf import PdfReader
inputs = [(number, ocr.selectable_text(page)) for number, page in enumerate(PdfReader(original).pages, 1)]
for pages in ({p['page'] for p in selected}, set(range(1, len(inputs) + 1))):
    try:
        ocr.preflight_review_routes(root, source, record, inputs, pages, pages)
    except ocr.SourceReviewRouteConflict as error:
        assert str(error).startswith('Review route conflict on pages'), str(error)
    else: raise AssertionError('Historical OCR route was not protected')
assert before == [ocr.file_fingerprint(p) for p in protected]
print(json.dumps({'sourceSha256': manifest['sourceFingerprint'], 'reviewPages': len(selected),
                  'nonemptyRawPages': sum(bool(p.read_text(encoding='utf-8').strip()) for p in protected[5:]),
                  'rawHashesDigest': hashlib.sha256(''.join(before[5:]).encode()).hexdigest(),
                  'bothSelectionsRejected': True, 'allArtifactsUnchanged': True}))
