"""Read-only PDF page/occurrence inventory, without a graphics interpretation engine.

Independent raster images require review. Page scans use the existing OCR
review reasons; vector drawing is an optional, visible suggestion, not a gate.
"""
import hashlib
import math
import time
from copy import deepcopy
from pdf_reader import read_pdf
from pypdf.generic import ContentStream, BooleanObject

MAX_OPERATIONS = 200000  # Per physical page, including expanded Form occurrences.
MAX_TOTAL_OPERATIONS = 2000000
MAX_FORM_DEPTH = 16
MAX_ATTACHMENT_NODES = 10000
PDF_INVENTORY_VERSION = 4
SCAN_PAGE_COVERAGE = .95
GEOMETRY_EPSILON = 1e-7  # PDF user-space units, for boundary round-off only.


def _matrix(value):
    result = tuple(float(v) for v in value)
    if len(result) != 6 or not all(math.isfinite(v) for v in result):
        raise ValueError('Invalid PDF transformation')
    return result


def _point(matrix, x, y):
    a, b, c, d, e, f = matrix
    return (a*x + c*y + e, b*x + d*y + f)


def _compose(current, local):
    a, b, c, d, e, f = local
    x, y = _point(current, e, f)
    return _matrix((current[0]*a + current[2]*b, current[1]*a + current[3]*b,
                    current[0]*c + current[2]*d, current[1]*c + current[3]*d, x, y))


def _rectangle(box, matrix=(1, 0, 0, 1, 0, 0)):
    x0, y0, x1, y1 = (float(v) for v in box)
    return [_point(matrix, x, y) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]


def _signed_area(polygon):
    return sum(a[0]*b[1] - b[0]*a[1] for a, b in zip(polygon, polygon[1:] + polygon[:1])) / 2


def _clip(subject, boundary):
    """Convex polygon intersection; avoids bounding-box-only scan exemptions."""
    if not boundary or not subject: return []
    if _signed_area(boundary) < 0: boundary = list(reversed(boundary))
    for a, b in zip(boundary, boundary[1:] + boundary[:1]):
        if not subject: break
        def side(p): return (b[0]-a[0])*(p[1]-a[1]) - (b[1]-a[1])*(p[0]-a[0])
        output = []
        previous = subject[-1]; before = side(previous)
        for current in subject:
            after = side(current)
            if (after >= 0) != (before >= 0):
                ratio = before / (before - after)
                output.append((previous[0] + ratio*(current[0]-previous[0]),
                               previous[1] + ratio*(current[1]-previous[1])))
            if after >= 0: output.append(current)
            previous, before = current, after
        subject = output
    return subject


def _image_geometry(matrix, clip, crop, known):
    if not known: return {'region': None, 'regionStatus': 'unknown'}
    polygon = _clip(_rectangle((0, 0, 1, 1), matrix), clip)
    width, height = crop[2]-crop[0], crop[3]-crop[1]
    if not polygon or abs(_signed_area(polygon)) <= 1e-12:
        return {'region': None, 'regionStatus': 'outside_crop', 'pageCoverage': {'area': 0, 'width': 0, 'height': 0}}
    xs, ys = zip(*polygon)
    region = [min(xs), min(ys), max(xs), max(ys)]
    return {'region': region, 'regionStatus': 'known', 'visiblePolygon': polygon, 'pageCoverage': {
        'area': abs(_signed_area(polygon))/(width*height),
        'width': (region[2]-region[0])/width, 'height': (region[3]-region[1])/height}}


def _image_mask_status(dictionary, inline=False):
    key = '/ImageMask' if '/ImageMask' in dictionary else '/IM' if inline and '/IM' in dictionary else None
    if key is None: return 'absent'
    value = dictionary[key]
    if hasattr(value, 'get_object'): value = value.get_object()
    if not isinstance(value, BooleanObject): return 'invalid'
    return 'true' if value.value else 'false'


def _polygon_contains(boundary, polygon):
    if len(boundary) < 3 or len(polygon) < 3 or abs(_signed_area(boundary)) <= 1e-12: return False
    if _signed_area(boundary) < 0: boundary = list(reversed(boundary))
    return all((b[0]-a[0])*(p[1]-a[1]) - (b[1]-a[1])*(p[0]-a[0])
               >= -GEOMETRY_EPSILON * math.hypot(b[0]-a[0], b[1]-a[1])
               for a, b in zip(boundary, boundary[1:] + boundary[:1]) for p in polygon)


def _scan_evidence(images):
    if not images or any(image['regionStatus'] != 'known' or image['imageMaskStatus'] == 'invalid' for image in images):
        return None
    bases = [image for image in images if image['imageMaskStatus'] in ('absent', 'false')]
    if len(bases) != 1: return None
    base = bases[0]
    if not all(base['pageCoverage'][key] + 1e-12 >= SCAN_PAGE_COVERAGE for key in ('area', 'width', 'height')):
        return None
    masks = [image for image in images if image is not base]
    if any(image['imageMaskStatus'] != 'true' or not _polygon_contains(base['visiblePolygon'], image['visiblePolygon']) for image in masks):
        return None
    return {'baseElementId': base['elementId'], 'maskElementIds': [image['elementId'] for image in masks]}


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
            or decision.get('status') not in ('reviewed', 'not_material', 'unresolved', 'deferred') or not text(decision.get('note'), 4000)):
            raise ValueError('Invalid retained PDF appearance identity')
        status = decision['status']
        prior_page = next((p for p in (previous_map.get('pdfInventory') or {}).get('pages', []) if p.get('elementId') == element_id), page)
        if status == 'deferred' and (prior_page['appearanceRequired'] or not prior_page['vectorReviewSuggested']):
            raise ValueError('Only optional vector proposals may be deferred')
        if status in ('unresolved', 'deferred'):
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


def attachment_inventory(reader, identity, checkpoint=None, seconds=1):
    """Scan catalog-reachable structural holders, never embedded payload bytes.

    Includes name trees, page annotations, structure elements and /AF on any
    reachable dictionary. Stream dictionaries are traversed; stream data is not.
    Parent/back references are handled by identity, not recursively revisited.
    Unreachable objects and content inside attachments are outside this scope.
    """
    items, gaps, seen = [], [], set()
    nodes = 0
    attachment_started = time.monotonic()
    holder_seen = set()
    exhausted = False

    def budget(location, depth):
        nonlocal nodes, exhausted
        if exhausted:
            return False
        if time.monotonic() - attachment_started > seconds:
            exhausted = True
            gaps.append({'reason': 'attachment_scan_time_limit', 'structuralPath': location})
            return False
        nodes += 1
        if nodes > MAX_ATTACHMENT_NODES:
            exhausted = True
            gaps.append({'reason': 'attachment_scan_node_limit', 'structuralPath': location})
            return False
        if depth > 32:
            gaps.append({'reason': 'attachment_scan_depth_limit', 'structuralPath': location})
            return False
        return True

    def resolve(value):
        return value.get_object() if hasattr(value, 'get_object') else value

    def add(value, location, name=None):
        spec = resolve(value)
        if not isinstance(spec, dict):
            gaps.append({'reason': 'invalid_attachment_specification', 'structuralPath': location})
            return
        items.append({'elementId': 'pdf-attachment-' + identity(location), 'structuralPath': location,
                      'name': str(name if name is not None else spec.get('/UF', spec.get('/F', ''))),
                      'embedded': bool(spec.get('/EF')), 'status': 'unreviewed'})
        gaps.append({'reason': 'attachment_not_processed', 'structuralPath': location})
        if checkpoint: checkpoint(dict(items=items, gaps=gaps, scanComplete=False, status='unknown', coverage='reachable_structural_holders'))

    def walk(value, location, depth=0):
        if not budget(location, depth): return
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
            for index in range(0, len(names), 2):
                if not budget(f'{location}/Names[{index // 2 + 1}]', depth + 1): break
                add(names[index + 1], f'{location}/Names[{index // 2 + 1}]', resolve(names[index]))
        kids = resolve(node.get('/Kids', []))
        if not isinstance(kids, list):
            gaps.append({'reason': 'invalid_attachment_children', 'structuralPath': location})
        else:
            for index, kid in enumerate(kids, 1):
                if exhausted: break
                walk(kid, f'{location}/Kids[{index}]', depth + 1)

    def holders(value, location, depth=0):
        if not budget(location, depth): return
        try:
            node = resolve(value)
            if not isinstance(node, (dict, list)): return
            ref = getattr(node, 'indirect_reference', None)
            key = (ref.idnum, ref.generation) if ref is not None else id(node)
            if key in holder_seen: return
            holder_seen.add(key)
            if isinstance(node, list):
                for index, child in enumerate(node, 1):
                    if exhausted: break
                    holders(child, f'{location}[{index}]', depth + 1)
                return
            if node.get('/Type') == '/Filespec' or '/EF' in node:
                add(node, location)
                return  # The declared payload is deliberately opaque.
            if node.get('/Subtype') == '/FileAttachment' and '/FS' not in node:
                gaps.append({'reason': 'invalid_attachment_specification', 'structuralPath': location + '/FS'})
            if location == 'catalog' and '/Names' in node and not isinstance(resolve(node.get('/Names')), dict):
                gaps.append({'reason': 'invalid_catalog_names', 'structuralPath': location + '/Names'})
            for name, child in node.items():
                if exhausted: break
                target = location + str(name)
                if name == '/AF':
                    associated = resolve(child)
                    if not isinstance(associated, list):
                        gaps.append({'reason': 'invalid_associated_files', 'structuralPath': target})
                    else:
                        for index, spec in enumerate(associated, 1):
                            item_path = f'{target}[{index}]'
                            if not budget(item_path, depth + 1): break
                            add(spec, item_path)
                elif name == '/EmbeddedFiles':
                    walk(child, target, depth + 1)
                elif name == '/FS' and node.get('/Subtype') == '/FileAttachment':
                    add(child, target)
                else:
                    holders(child, target, depth + 1)
        except Exception as error:
            # A failed object resolution must not silently certify absence.
            gaps.append({'reason': 'attachment_holder_unreadable', 'structuralPath': location,
                         'errorType': type(error).__name__})

    holders(reader.trailer.raw_get('/Root'), 'catalog')
    complete = not any(gap['reason'] != 'attachment_not_processed' for gap in gaps)
    return {'items': items, 'gaps': gaps, 'coverage': 'reachable_structural_holders',
            'scanComplete': complete, 'status': 'complete' if complete else 'unknown',
            'scope': 'Catalog-reachable dictionaries and arrays, including EmbeddedFiles, AF, pages, annotations and structure; excludes embedded payloads and unreachable objects.',
            'nodeLimit': MAX_ATTACHMENT_NODES, 'depthLimit': 32}


class InventoryBudgetExhausted(Exception):
    pass


def classify_page_inventory(info, images):
    """An incomplete scan candidate is uncertainty, not an independent image."""
    full = info['scanStatus'] == 'complete'
    evidence = _scan_evidence(images)
    info.pop('scanEvidence', None)
    info.pop('scanCandidateEvidence', None)
    info.update(imageCount=len(images), scanPage=full and evidence is not None,
                appearanceRequired=bool(images) and evidence is None,
                vectorReviewSuggested=info['vectorPaintOperations'] > 0,
                vectorPresence='present' if info['vectorPaintOperations'] else 'absent' if full else 'unknown')
    info['appearanceStatus'] = 'pending' if info['appearanceRequired'] else 'not_required'
    info['appearanceBasis'] = 'inventory_incomplete' if not full else 'page_scan_ocr_route' if evidence else 'independent_raster_images' if images else 'no_visual_components_detected'
    if evidence:
        info['scanEvidence' if full else 'scanCandidateEvidence'] = evidence
    for image in images:
        image['role'] = ('page_scan' if full else 'page_scan_candidate') if evidence else 'independent_image'


def inventory_pdf(source, *, checkpoint=None, seconds=12, page_seconds=3, previous=None,
                  operation_limit=None, total_limit=MAX_TOTAL_OPERATIONS, skip_pages=(), attachment_seconds=1):
    started = time.monotonic()
    operation_limit = MAX_OPERATIONS if operation_limit is None else operation_limit
    original = source.read_bytes()
    if len(original) > 128000000: raise ValueError('PDF inventory input exceeds its byte limit')
    source_sha = hashlib.sha256(original).hexdigest()
    reader, read_diagnostics = read_pdf(original)
    if reader.is_encrypted: raise ValueError('Encrypted PDF inventory requires a supported unlocked source')
    if not 1 <= len(reader.pages) <= 10000: raise ValueError('PDF inventory page limit exceeded')
    result = {'inventoryVersion': PDF_INVENTORY_VERSION, 'sourceSha256': source_sha, 'pageCount': len(reader.pages),
              'pages': [], 'images': [], 'gaps': [], 'scanComplete': False, 'scanStatus': 'not_started',
              'operationsSeen': 0, 'operationCountScope': 'current_scan_attempt', 'operationLimitPerPage': operation_limit, 'totalOperationLimit': total_limit}
    result['readDiagnostics'] = read_diagnostics
    operations_seen = 0
    paint = {b'S', b's', b'f', b'F', b'f*', b'B', b'B*', b'b', b'b*', b'sh'}
    def identity(value): return hashlib.sha256((source_sha + ':' + value).encode()).hexdigest()
    def gap(page, reason, location): result['gaps'].append({'pageNumber': page, 'reason': reason, 'structuralPath': location})
    # Establish all physical identities before parsing any content streams.
    for number, page in enumerate(reader.pages, 1):
        location = f'page[{number}]'
        info = {'pageNumber': number, 'sourceLocation': location, 'elementId': 'pdf-page-' + identity(location),
                'mediaBox': [float(v) for v in page.mediabox], 'cropBox': [float(v) for v in page.cropbox],
                'rotation': int(page.get('/Rotate', 0)), 'vectorPaintOperations': 0, 'textShowingOperations': 0,
                'appearanceStatus': 'not_required', 'appearanceRequired': False,
                'appearanceBasis': 'no_visual_components_detected',
                'componentCoverage': 'unknown', 'reviewScope': 'whole_physical_page'}
        result['pages'].append(info)
        info.update(scanStatus='not_started', operationsSeen=0, vectorPresence='unknown', imageCount=0,
                    scanPage=False, vectorReviewSuggested=False, appearanceBasis='inventory_incomplete')
    result['attachments'] = dict(items=[], gaps=[], scanComplete=False, status='unknown', coverage='reachable_structural_holders')
    result['attachmentsStatus'] = 'unknown'
    if checkpoint: checkpoint(result, dict(phase='attachment_scan', structuralPath='catalog'))
    def attachment_checkpoint(value):
        result['attachments'] = value
        result['gaps'] = list(value['gaps'])
        if checkpoint: checkpoint(result, dict(phase='attachment_scan', structuralPath='catalog'))
    attachments = attachment_inventory(reader, identity, attachment_checkpoint, seconds=attachment_seconds)
    result['gaps'] = []

    result['attachments'] = attachments
    result['attachmentsStatus'] = attachments['status']
    result['gaps'].extend(attachments['gaps'])
    if previous:
        from pdf_inventory_contract import valid_pdf_inventory
        if not valid_pdf_inventory(previous, source_sha) or previous['pageCount'] != result['pageCount']:
            raise ValueError('Invalid previous PDF inventory')
        for index, info in enumerate(result['pages']):
            old = previous['pages'][index]
            if (old['mediaBox'], old['cropBox'], old['rotation']) != (info['mediaBox'], info['cropBox'], info['rotation']):
                raise ValueError('PDF geometry changed during inventory')
            if previous['inventoryVersion'] == 3 or old['scanStatus'] == 'complete' or index + 1 in skip_pages:
                result['pages'][index] = deepcopy(old)
                if previous['inventoryVersion'] == 3:
                    result['pages'][index].update(scanStatus='complete', vectorPresence='present' if old['vectorPaintOperations'] else 'absent')
                result['pages'][index].setdefault('operationsSeen', 0)
                result['images'].extend(deepcopy([i for i in previous['images'] if i['pageNumber'] == index + 1]))
                result['gaps'].extend(deepcopy([g for g in previous['gaps'] if g.get('pageNumber') == index + 1]))
    def publish(active=None):
        result['operationsSeen'] = operations_seen
        result['elapsedSeconds'] = time.monotonic() - started
        complete = all(p['scanStatus'] == 'complete' for p in result['pages'])
        result['scanComplete'] = complete
        result['scanStatus'] = 'complete' if complete else 'partial' if any(p['scanStatus'] != 'not_started' for p in result['pages']) else 'not_started'
        if checkpoint:
            snapshot = deepcopy(result)
            for pending in snapshot['pages']:
                if pending['scanStatus'] == 'complete': continue
                found = [i for i in snapshot['images'] if i['pageNumber'] == pending['pageNumber'] and i['regionStatus'] != 'outside_crop']
                classify_page_inventory(pending, found)
            checkpoint(snapshot, active)
    publish()
    for number, page in enumerate(reader.pages, 1):
        info = result['pages'][number - 1]
        if info['scanStatus'] == 'complete' or number in skip_pages: continue
        location = info['sourceLocation']
        if operations_seen >= total_limit or time.monotonic() - started >= seconds:
            gap(number, 'inventory_resource_limit', location)
            result['gaps'][-1].update(limitKind='total_operations' if operations_seen >= total_limit else 'time',
                                     operationsSeen=operations_seen, pageOperationsSeen=0, phase='before_page',
                                     totalOperationLimit=total_limit, operationLimit=operation_limit, timeLimitSeconds=seconds)
            break
        page_started = time.monotonic()
        info['scanStatus'] = 'partial'
        active = dict(pageNumber=number, structuralPath=location, phase='content_decode', pageStarted=page_started)
        publish(active)
        crop = info['cropBox']
        if len(crop) != 4 or not all(math.isfinite(v) for v in crop) or crop[0] >= crop[2] or crop[1] >= crop[3]:
            raise ValueError('Invalid PDF CropBox')
        def walk(stream, resources, trail, ancestors=(), matrix=(1, 0, 0, 1, 0, 0), clip=None, known=True):
            nonlocal operations_seen
            clip = _rectangle(crop) if clip is None else clip
            stack, path_rectangles, path_supported, clipping = [], [], True, False
            resources = resources.get_object() if hasattr(resources, 'get_object') else resources
            if len(ancestors) > MAX_FORM_DEPTH:
                gap(number, 'form_depth_limit', trail); return
            active.update(structuralPath=trail, phase='content_decode')
            publish(active)
            parsed = ContentStream(stream, reader)
            for index, (operands, operator) in enumerate(parsed.operations, 1):
                operations_seen += 1
                info['operationsSeen'] += 1
                current = f'{trail}/op[{index}]'
                if info['operationsSeen'] > operation_limit or operations_seen > total_limit or time.monotonic() - started >= seconds or time.monotonic() - page_started >= page_seconds:
                    gap(number, 'inventory_resource_limit', current)
                    result['gaps'][-1].update(limitKind='page_operations' if info['operationsSeen'] > operation_limit else 'total_operations' if operations_seen > total_limit else 'time',
                        operationsSeen=operations_seen, pageOperationsSeen=info['operationsSeen'], operationLimit=operation_limit,
                        totalOperationLimit=total_limit, phase='content_walk')
                    raise InventoryBudgetExhausted()

                if info['operationsSeen'] % 512 == 0:
                    active.update(structuralPath=current, phase='content_walk'); publish(active)
                if operator == b'q': stack.append((matrix, clip, known))
                elif operator == b'Q':
                    if stack: matrix, clip, known = stack.pop()
                    else: known = False; gap(number, 'unbalanced_graphics_state', current)
                elif operator == b'cm': matrix = _compose(matrix, _matrix(operands))
                elif operator == b're':
                    x, y, w, h = (float(v) for v in operands)
                    path_rectangles.append(_rectangle((x, y, x+w, y+h), matrix))
                elif operator in (b'm', b'l', b'c', b'v', b'y', b'h'): path_supported = False
                elif operator in (b'W', b'W*'): clipping = True
                if operator in paint - {b'sh'} or operator == b'n':
                    if clipping:
                        if path_supported and len(path_rectangles) == 1: clip = _clip(clip, path_rectangles[0])
                        else: known = False
                    path_rectangles, path_supported, clipping = [], True, False
                if operator in paint: info['vectorPaintOperations'] += 1
                if operator in (b'Tj', b'TJ', b"'", b'"'): info['textShowingOperations'] += 1
                if operator == b'INLINE IMAGE':
                    result['images'].append({'elementId': 'pdf-image-' + identity(current), 'pageNumber': number,
                        'sourceLocation': location, 'structuralPath': current, 'kind': 'inline', 'resourceIdentity': None,
                        'imageMaskStatus': _image_mask_status(operands['settings'], inline=True),
                        **_image_geometry(matrix, clip, crop, known)})
                if operator == b'INLINE IMAGE':
                    active.update(structuralPath=current, phase='content_walk'); publish(active)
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
                        'imageMaskStatus': _image_mask_status(obj),
                        'height': int(obj.get('/Height', 0)), **_image_geometry(matrix, clip, crop, known)})
                    active.update(structuralPath=current, phase='content_walk'); publish(active)
                elif obj.get('/Subtype') == '/Form':
                    if key in ancestors: gap(number, 'cyclic_form', current)
                    else:
                        form_matrix = _compose(matrix, _matrix(obj.get('/Matrix', (1, 0, 0, 1, 0, 0))))
                        bbox = obj.get('/BBox')
                        form_clip = _clip(clip, _rectangle(bbox, form_matrix)) if bbox is not None else clip
                        walk(obj, obj.get('/Resources', resources), current + '/form', (*ancestors, key),
                             form_matrix, form_clip, known and bbox is not None)
                else: gap(number, 'unsupported_xobject', current)
        try:
            contents = page.get_contents()
            if contents is not None: walk(contents, page.get('/Resources') or {}, location)
            info['scanStatus'] = 'complete'
        except InventoryBudgetExhausted:
            pass

        if page.get('/Annots'): gap(number, 'annotations_not_interpreted', location)
        images = [image for image in result['images'] if image['pageNumber'] == number and image['regionStatus'] != 'outside_crop']
        if any(image['regionStatus'] == 'unknown' for image in images):
            info['geometryLimit'] = 'Image clipping could not be classified; detected images retain targeted review obligations.'
        classify_page_inventory(info, images)
        scan = info['scanPage']
        if scan:
            info['scanDetectionLimit'] = 'Visual content within a page scan is detected only through available OCR review reasons; embedded selectable text is not visual verification.'
        if info['appearanceRequired']: gap(number, 'appearance_requires_visual_review', location)
        publish()
    publish()
    if source.read_bytes() != original: raise ValueError('PDF changed during inventory')
    return result


def retain_registered_pdf_text(root, relative, record, inventory, lines, entries):
    """Retain approved content by physical identity, even with an incomplete scan."""
    import json
    from project_layout import existing_project_path
    from pdf_inventory_contract import valid_pdf_inventory
    previous = record.get('lastProcessed') or {}
    if previous.get('sourceSha256') != inventory['sourceSha256'] or not previous.get('pdfInventoryVersion'): return {}
    try:
        old_map_path = existing_project_path(root, previous['locationMapPath'])
        old_text_path = existing_project_path(root, previous['parsedTextPath'])
        raw_map, raw_text = old_map_path.read_bytes(), old_text_path.read_bytes()
        if hashlib.sha256(raw_map).hexdigest() != previous.get('locationMapSha256') or hashlib.sha256(raw_text).hexdigest() != previous.get('canonicalTextSha256'):
            raise ValueError('Retained PDF review artifacts changed')
        old_map = json.loads(raw_map)
        if (old_map.get('sourcePath') != relative or old_map.get('canonicalTextSha256') != previous['canonicalTextSha256']
            or not valid_pdf_inventory(old_map.get('pdfInventory'), inventory['sourceSha256'])):
            raise ValueError('Retained PDF review identity changed')
    except (OSError, KeyError, ValueError):
        if (not inventory['scanComplete'] or any(p['appearanceRequired'] or p['vectorReviewSuggested'] for p in inventory['pages'])
            or record.get('coverageSubmissions') or previous.get('coverageSubmissions')
            or (previous.get('visualCoverage') or {}).get('resolvedCount', 0)):
            raise ValueError('Retained PDF visual evidence is unavailable; preserve existing artifacts and restore that evidence before completing OCR')
        return {}
    return retain_pdf_appearance(inventory, old_map, raw_text.decode('utf-8'), lines, entries)
