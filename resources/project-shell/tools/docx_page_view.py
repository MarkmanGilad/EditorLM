"""Retained Writer page views, without changing sources or canonical publications."""
import argparse
import hashlib
import json
import re
from pathlib import Path
import tempfile
import unicodedata

from project_layout import ensure_managed_directory, existing_project_path, local_io_root, publish_immutable, read_registry_text, require_evidence_source
from runtime_guard import verify_managed_runtime


def sha(data): return hashlib.sha256(data).hexdigest()
def normalized(text):
    # Matching only: presentation forms, bidi controls, whitespace and punctuation
    # differ between OOXML and PDF. Never publish this as corrected source text.
    return ''.join(c for c in unicodedata.normalize('NFKC', text) if c.isalnum())


def spans_adjacent_pages(needle, left, right):
    """A full match must contribute at least 24 characters on each page."""
    low, high = max(24, len(needle) - len(right)), min(len(left), len(needle) - 24)
    if low > high or needle[:low] not in left or needle[high:] not in right:
        return False
    # A longer matching prefix always contains the shorter ones. Find the
    # longest permitted match, then verify the entire remaining suffix. If
    # that suffix is absent, no earlier split could match the second page.
    while low < high:
        mid = (low + high + 1) // 2
        if needle[:mid] in left:
            low = mid
        else:
            high = mid - 1
    return needle[low:] in right


def map_entries(lines, entries, page_texts):
    pages = [normalized(p) for p in page_texts]
    result = []
    for entry in entries:
        if entry.get('kind') != 'paragraph': continue
        start, end = entry['parsedTextLineStart'], entry['parsedTextLineEnd']
        needle = normalized('\n'.join(lines[start - 1:end]))
        mapped = {'sourceLocation': entry['sourceLocation'], 'lineStart': start, 'lineEnd': end}
        if len(needle) < 24 or len(needle) > 20000:
            result.append({**mapped, 'status': 'unresolved', 'reason': 'short_or_repeated_text'})
            continue
        hits = [(i + 1, i + 1) for i, p in enumerate(pages) if needle in p]
        # A whole paragraph may cross a page boundary. Require all characters,
        # in order, on adjacent pages; never extrapolate from one matching quote.
        if not hits and len(needle) >= 48:
            for i in range(len(pages) - 1):
                if spans_adjacent_pages(needle, pages[i], pages[i + 1]):
                    hits.append((i + 1, i + 2))
                    if len(hits) > 1: break
        if len(hits) == 1:
            first, last = hits[0]
            result.append({**mapped, 'status': 'matched', 'pageStart': first, 'pageEnd': last,
                           'basis': 'complete_normalized_text_match'})
        else:
            result.append({**mapped, 'status': 'unresolved', 'reason': 'ambiguous_text' if hits else 'text_not_matched'})
    return result


def cache_key(source_hash, text_hash, map_hash):
    return sha(('\n'.join([source_hash, text_hash, map_hash])).encode())


def immutable(path, data):
    publish_immutable(path, data, 'Retained page evidence changed.')


def prepare(root, source):
    from office_renderer import DocumentRenderer
    from pypdf import PdfReader
    root = local_io_root(root.resolve())
    source = require_evidence_source(root, source)
    if not source.lower().endswith('.docx'): raise ValueError('Word page views require DOCX.')
    original = existing_project_path(root, source)
    registry = json.loads(read_registry_text(existing_project_path(root, '.editorlm/state/source-registry.json')))
    record = registry['sources'][source]
    processed = record['lastProcessed']
    original_hash = sha(original.read_bytes())
    text_bytes = existing_project_path(root, processed['parsedTextPath']).read_bytes()
    map_bytes = existing_project_path(root, processed['locationMapPath']).read_bytes()
    text_hash, map_hash = sha(text_bytes), sha(map_bytes)
    location_map = json.loads(map_bytes)
    if (original_hash != processed['sourceSha256'] or text_hash != processed['canonicalTextSha256']
            or map_hash != processed['locationMapSha256'] or location_map['sourceSha256'] != original_hash
            or location_map['canonicalTextSha256'] != text_hash or location_map['sourcePath'] != source):
        raise ValueError('Source publication changed; refresh before mapping pages.')
    key = cache_key(original_hash, text_hash, map_hash)
    directory = ensure_managed_directory(root, 'derived', 'source-pages')
    pointer = directory / ('current-' + key + '.json')
    if pointer.exists():
        pointer.resolve().relative_to(directory.resolve())
        cached = json.loads(pointer.read_text())
        if not isinstance(cached, dict) or not re.fullmatch(r'[a-f0-9]{64}', str(cached.get('renderId', ''))):
            raise ValueError('Invalid retained page pointer.')
        return {'renderId': cached['renderId']}
    def fail(reason): raise ValueError(reason)
    with tempfile.TemporaryDirectory(prefix='pagination-', dir=directory) as temp:
        render = DocumentRenderer(temp, fail).render(original, temp)
        pdf = Path(render.pop('path'))
        pdf_data = pdf.read_bytes()
        pages = [p.extract_text() or '' for p in PdfReader(pdf, strict=True).pages]
    pdf_relative = '.editorlm/derived/source-pages/' + sha(pdf_data) + '.pdf'
    manifest = {'schemaVersion': 1, 'kind': 'docx-page-view', 'sourceSha256': original_hash,
                'canonicalTextSha256': text_hash, 'locationMapSha256': map_hash,
                'pdfPath': pdf_relative, 'pdfSha256': sha(pdf_data), 'pageCount': len(pages),
                'pageBasis': 'retained_writer_render', 'renderer': render,
                'locations': map_entries(text_bytes.decode('utf8').splitlines(), location_map['entries'], pages)}
    data = (json.dumps(manifest, ensure_ascii=False, sort_keys=True) + '\n').encode('utf8')
    render_id = sha(data)
    # Do not publish a view of a source or canonical text that changed mid-render.
    if (sha(original.read_bytes()) != original_hash
            or existing_project_path(root, processed['parsedTextPath']).read_bytes() != text_bytes
            or existing_project_path(root, processed['locationMapPath']).read_bytes() != map_bytes):
        raise ValueError('Source publication changed while rendering.')
    immutable(directory / (sha(pdf_data) + '.pdf'), pdf_data)
    immutable(directory / (render_id + '.json'), data)
    result = {'renderId': render_id}
    immutable(pointer, (json.dumps(result) + '\n').encode())
    return result


if __name__ == '__main__':
    verify_managed_runtime()
    parser = argparse.ArgumentParser()
    parser.add_argument('--project-root', required=True)
    parser.add_argument('--source', required=True)
    args = parser.parse_args()
    print(json.dumps(prepare(Path(args.project_root), args.source)))
