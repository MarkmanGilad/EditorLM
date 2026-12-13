#!/usr/bin/env python3
"""One bounded continuation owned by the existing source-processing job."""
import argparse
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import uuid

from pdf_inventory import bounded_inventory_pdf, cached_inventory, inventory_needs_continuation
from project_layout import existing_project_path, local_io_root, require_evidence_source
from registry_state import registry_lock, read_registry_file, save_registry_state
from runtime_guard import verify_managed_runtime
from source_state import source_content_binding


def continue_inventory(root, relative):
    source = existing_project_path(root, relative)
    target = root / '.editorlm/state/source-registry.json'
    registry = read_registry_file(target)
    record = registry['sources'].get(relative)
    if not record or record.get('format') != 'pdf': return False
    previous = cached_inventory(root, relative, source, registry)
    if not previous or not inventory_needs_continuation(previous) or previous.get('continuationAttempted'): return False
    binding = source_content_binding(record)
    result = bounded_inventory_pdf(source, previous=previous, continuation=True)
    # Heavy parsing is over. Re-read and apply only to the current publication.
    lock = root / '.editorlm/ocr-review-locks' / hashlib.sha256(relative.encode()).hexdigest()
    with registry_lock(lock):
        registry = read_registry_file(target)
        current = registry['sources'].get(relative)
        if not current or source_content_binding(current) != binding: return False
        latest = cached_inventory(root, relative, source, registry)
        if not latest or not inventory_needs_continuation(latest) or latest.get('continuationAttempted'): return False
        p = current['lastProcessed']
        map_path = existing_project_path(root, p['locationMapPath'])
        mapping = json.loads(map_path.read_bytes())
        if hashlib.sha256(map_path.read_bytes()).hexdigest() != p['locationMapSha256']: return False
        text_path = existing_project_path(root, p['parsedTextPath'])
        if hashlib.sha256(text_path.read_bytes()).hexdigest() != p['canonicalTextSha256']: return False
        if mapping.get('canonicalTextSha256') != p['canonicalTextSha256']: return False
        old_images = {image['elementId'] for image in latest['images'] if image.get('role') == 'independent_image'}
        reviews = mapping.get('pdfAppearanceReviews') or {}
        for page in result['pages']:
            discovered = any(i['pageNumber'] == page['pageNumber'] and i['elementId'] not in old_images
                and i.get('role') == 'independent_image' for i in result['images'])
            old_page = latest['pages'][page['pageNumber'] - 1]
            if old_page.get('reviewNeedsRefresh') or discovered and reviews.get(page['elementId'], {}).get('status') in ('reviewed', 'not_material', 'deferred'):
                page['reviewNeedsRefresh'] = True
        mapping['pdfInventory'] = result
        candidate = map_path.with_name('location-map.inventory-' + uuid.uuid4().hex + '.json')
        candidate.write_text(json.dumps(mapping, ensure_ascii=True, indent=2) + '\n', encoding='utf-8', newline='\n')
        expected_map_sha = p['locationMapSha256']
        current['lastProcessed'] = {**deepcopy(p), 'locationMapPath': candidate.relative_to(root).as_posix(),
            'locationMapSha256': hashlib.sha256(candidate.read_bytes()).hexdigest()}
        save_registry_state(root, registry, dict(at=datetime.now(timezone.utc).isoformat(),
            relativePath=relative, operation='pdf-inventory-publication', outcome='inventory-updated', expectedMapSha256=expected_map_sha))
        return True


if __name__ == '__main__':
    verify_managed_runtime()
    parser = argparse.ArgumentParser()
    parser.add_argument('--project-root', required=True)
    parser.add_argument('--source', required=True)
    args = parser.parse_args()
    root = local_io_root(Path(args.project_root).resolve())
    relative = require_evidence_source(root, args.source)
    continue_inventory(root, relative)
