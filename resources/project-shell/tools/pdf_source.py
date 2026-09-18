"""Read-only PDF page/occurrence inventory, without a graphics interpretation engine.

Every page retains a whole-page appearance candidate. Image/resource detection
does not establish complete vector, clipping, annotation or semantic coverage.
"""
import hashlib
from io import BytesIO
from pypdf import PdfReader
from pypdf.generic import ContentStream

MAX_OPERATIONS = 200000
MAX_FORM_DEPTH = 16
MAX_ATTACHMENT_NODES = 10000


def retain_pdf_appearance(inventory, previous_map, previous_text, lines, entries):
    """Carry explicit same-source appearance decisions into a new OCR generation.

    The caller verifies the prior registry/map/text hashes before calling. OCR
    confirmation is never converted to an appearance decision here.
    """
    if previous_map.get('sourceSha256') != inventory['sourceSha256']:
        return {}
    decisions = previous_map.get('pdfAppearanceReviews') or {}
    if not isinstance(decisions, dict): raise ValueError('Invalid retained PDF appearance decisions')
    pages = {page['elementId']: page for page in inventory['pages']}
    previous_lines = previous_text.removesuffix('\n').split('\n')
    old_entries = previous_map.get('entries', [])
    for element_id, decision in decisions.items():
        page = pages.get(element_id)
        text = lambda value, limit: isinstance(value, str) and bool(value.strip()) and len(value) <= limit
        if (not page or not isinstance(decision, dict)
            or set(decision) - {'sourceSha256', 'elementId', 'pageNumber', 'status', 'note', 'basis', 'reviewScope', 'text', 'textOrigin'}
            or decision.get('sourceSha256') != inventory['sourceSha256'] or decision.get('elementId') != element_id
            or type(decision.get('pageNumber')) is not int or decision['pageNumber'] != page['pageNumber']
            or decision.get('status') not in ('reviewed', 'not_material', 'unresolved') or not text(decision.get('note'), 4000)):
            raise ValueError('Invalid retained PDF appearance identity')
        status = decision['status']
        if status == 'unresolved':
            if any(key in decision for key in ('basis', 'reviewScope', 'text', 'textOrigin')):
                raise ValueError('Unresolved PDF appearance cannot retain approval')
        elif decision.get('reviewScope') != 'whole_physical_page' or not text(decision.get('basis'), 4000):
            raise ValueError('Retained PDF appearance requires whole-page basis')
        matched = [entry for entry in old_entries if entry.get('kind') == 'pdf-appearance-review' and entry.get('elementId') == element_id]
        if status != 'reviewed':
            if matched or 'text' in decision or 'textOrigin' in decision:
                raise ValueError('Unpublished PDF appearance contains text')
            continue
        if (len(matched) != 1 or not text(decision.get('text'), 16000)
            or decision.get('textOrigin') not in ('visual_description', 'visual_transcription')):
            raise ValueError('Retained PDF appearance requires published text')
        entry = matched[0]
        start, end = entry.get('parsedTextLineStart'), entry.get('parsedTextLineEnd')
        if (type(start) is not int or type(end) is not int or not 1 <= start <= end <= len(previous_lines)
            or entry.get('sourceLocation') != page['sourceLocation'] or entry.get('textOrigin') != decision['textOrigin']
            or '\n'.join(previous_lines[start - 1:end]) != decision['text']):
            raise ValueError('Retained PDF appearance text changed')
        lines.append(''); start = len(lines) + 1
        lines.extend(decision['text'].split('\n'))
        entries.append(dict(kind='pdf-appearance-review', elementId=element_id, pageNumber=page['pageNumber'],
            sourceLocation=page['sourceLocation'], textOrigin=decision['textOrigin'], parsedTextLineStart=start, parsedTextLineEnd=len(lines)))
    if any(entry.get('kind') == 'pdf-appearance-review' and entry.get('elementId') not in decisions for entry in old_entries):
        raise ValueError('Retained PDF appearance entry has no decision')
    for entry in old_entries:
        if entry.get('kind') != 'alternative-result': continue
        start, end = entry.get('parsedTextLineStart'), entry.get('parsedTextLineEnd')
        if type(start) is not int or type(end) is not int or not 1 <= start <= end <= len(previous_lines):
            raise ValueError('Retained PDF alternative result has invalid locations')
        lines.append(''); new_start = len(lines) + 1
        lines.extend(previous_lines[start - 1:end])
        entries.append({**entry, 'parsedTextLineStart': new_start, 'parsedTextLineEnd': len(lines)})
    return decisions


def attachment_inventory(reader, identity):
    """Inventory declarations only; never open embedded payloads or external files."""
    items, gaps, seen = [], [], set()
    nodes = 0

    def resolve(value):
        return value.get_object() if hasattr(value, 'get_object') else value

    def add(value, location, name=None):
        if len(items) >= MAX_ATTACHMENT_NODES:
            raise ValueError('PDF attachment inventory limit exceeded')
        spec = resolve(value)
        if not isinstance(spec, dict):
            gaps.append({'reason': 'invalid_attachment_specification', 'structuralPath': location})
            return
        items.append({'elementId': 'pdf-attachment-' + identity(location), 'structuralPath': location,
                      'name': str(name if name is not None else spec.get('/UF', spec.get('/F', ''))),
                      'embedded': bool(spec.get('/EF')), 'status': 'unreviewed'})
        gaps.append({'reason': 'attachment_not_processed', 'structuralPath': location})

    def walk(value, location, depth=0):
        nonlocal nodes
        nodes += 1
        if nodes > MAX_ATTACHMENT_NODES or depth > 32:
            raise ValueError('PDF attachment inventory limit exceeded')
        node = resolve(value)
        ref = getattr(node, 'indirect_reference', None)
        key = (ref.idnum, ref.generation) if ref is not None else id(node)
        if key in seen:
            gaps.append({'reason': 'repeated_attachment_name_tree_node', 'structuralPath': location})
            return
        seen.add(key)
        if not isinstance(node, dict):
            gaps.append({'reason': 'invalid_attachment_name_tree', 'structuralPath': location})
            return
        names = resolve(node.get('/Names', []))
        if not isinstance(names, list) or len(names) % 2:
            gaps.append({'reason': 'invalid_attachment_names', 'structuralPath': location})
        else:
            if len(names) > MAX_ATTACHMENT_NODES * 2:
                raise ValueError('PDF attachment inventory limit exceeded')
            for index in range(0, len(names), 2):
                add(names[index + 1], f'{location}/Names[{index // 2 + 1}]', resolve(names[index]))
        kids = resolve(node.get('/Kids', []))
        if not isinstance(kids, list):
            gaps.append({'reason': 'invalid_attachment_children', 'structuralPath': location})
        else:
            for index, kid in enumerate(kids, 1): walk(kid, f'{location}/Kids[{index}]', depth + 1)

    root = reader.trailer['/Root']
    names = resolve(root.get('/Names', {}))
    if isinstance(names, dict) and '/EmbeddedFiles' in names:
        walk(names['/EmbeddedFiles'], 'catalog/Names/EmbeddedFiles')
    elif not isinstance(names, dict):
        gaps.append({'reason': 'invalid_catalog_names', 'structuralPath': 'catalog/Names'})
    associated = resolve(root.get('/AF', []))
    if not isinstance(associated, list):
        gaps.append({'reason': 'invalid_associated_files', 'structuralPath': 'catalog/AF'})
    else:
        if len(associated) > MAX_ATTACHMENT_NODES:
            raise ValueError('PDF attachment inventory limit exceeded')
        for index, value in enumerate(associated, 1): add(value, f'catalog/AF[{index}]')
    # Page annotations, structure elements and arbitrary associated-file holders
    # are outside this bounded catalog walk. Absence here never proves absence.
    return {'items': items, 'gaps': gaps, 'coverage': 'catalog_only', 'status': 'unknown'}


def inventory_pdf(source):
    original = source.read_bytes()
    if len(original) > 128000000: raise ValueError('PDF inventory input exceeds its byte limit')
    source_sha = hashlib.sha256(original).hexdigest()
    reader = PdfReader(BytesIO(original), strict=False)
    if reader.is_encrypted: raise ValueError('Encrypted PDF inventory requires a supported unlocked source')
    if not 1 <= len(reader.pages) <= 10000: raise ValueError('PDF inventory page limit exceeded')
    result = {'inventoryVersion': 1, 'sourceSha256': source_sha, 'pageCount': len(reader.pages),
              'pages': [], 'images': [], 'gaps': [], 'scanComplete': False}
    operations_seen = 0
    paint = {b'S', b's', b'f', b'F', b'f*', b'B', b'B*', b'b', b'b*', b'sh'}
    def identity(value): return hashlib.sha256((source_sha + ':' + value).encode()).hexdigest()
    def gap(page, reason, location): result['gaps'].append({'pageNumber': page, 'reason': reason, 'structuralPath': location})
    for number, page in enumerate(reader.pages, 1):
        location = f'page[{number}]'
        info = {'pageNumber': number, 'sourceLocation': location, 'elementId': 'pdf-page-' + identity(location),
                'mediaBox': [float(v) for v in page.mediabox], 'cropBox': [float(v) for v in page.cropbox],
                'rotation': int(page.get('/Rotate', 0)), 'vectorPaintOperations': 0, 'textShowingOperations': 0,
                'appearanceStatus': 'pending', 'componentCoverage': 'unknown', 'reviewScope': 'whole_physical_page'}
        result['pages'].append(info)
        def walk(stream, resources, trail, ancestors=()):
            nonlocal operations_seen
            resources = resources.get_object() if hasattr(resources, 'get_object') else resources
            if len(ancestors) > MAX_FORM_DEPTH:
                gap(number, 'form_depth_limit', trail); return
            parsed = ContentStream(stream, reader)
            for index, (operands, operator) in enumerate(parsed.operations, 1):
                operations_seen += 1
                if operations_seen > MAX_OPERATIONS: raise ValueError('PDF inventory operation limit exceeded')
                current = f'{trail}/op[{index}]'
                if operator in paint: info['vectorPaintOperations'] += 1
                if operator in (b'Tj', b'TJ', b"'", b'"'): info['textShowingOperations'] += 1
                if operator == b'INLINE IMAGE':
                    result['images'].append({'elementId': 'pdf-image-' + identity(current), 'pageNumber': number,
                        'sourceLocation': location, 'structuralPath': current, 'kind': 'inline', 'resourceIdentity': None,
                        'region': None, 'regionStatus': 'unknown'})
                if operator != b'Do': continue
                name = str(operands[0]) if operands else ''
                xobjects = resources.get('/XObject') or {}
                if hasattr(xobjects, 'get_object'): xobjects = xobjects.get_object()
                raw = xobjects.get(name)
                if raw is None:
                    gap(number, 'missing_xobject', current); continue
                obj = raw.get_object()
                ref = getattr(obj, 'indirect_reference', None)
                key = f'{ref.idnum}:{ref.generation}' if ref is not None else current
                if obj.get('/Subtype') == '/Image':
                    result['images'].append({'elementId': 'pdf-image-' + identity(current), 'pageNumber': number,
                        'sourceLocation': location, 'structuralPath': current, 'kind': 'xobject', 'resourceName': name,
                        'resourceIdentity': identity('object:' + key), 'width': int(obj.get('/Width', 0)),
                        'height': int(obj.get('/Height', 0)), 'region': None, 'regionStatus': 'unknown'})
                elif obj.get('/Subtype') == '/Form':
                    if key in ancestors: gap(number, 'cyclic_form', current)
                    else: walk(obj, obj.get('/Resources', resources), current + '/form', (*ancestors, key))
                else: gap(number, 'unsupported_xobject', current)
        contents = page.get_contents()
        if contents is not None: walk(contents, page.get('/Resources') or {}, location)
        if page.get('/Annots'): gap(number, 'annotations_not_interpreted', location)
        gap(number, 'appearance_requires_visual_review', location)
    attachments = attachment_inventory(reader, identity)
    result['attachments'] = attachments
    result['attachmentsStatus'] = attachments['status']
    result['gaps'].extend(attachments['gaps'])
    result['scanComplete'] = True
    if source.read_bytes() != original: raise ValueError('PDF changed during inventory')
    return result
