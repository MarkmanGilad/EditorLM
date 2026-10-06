"""Read-time PDF inventory validation, without rewriting stored v3 data."""
import hashlib
import math


def valid_pdf_inventory(value, source_sha):
    from pdf_source import _signed_area, _polygon_contains
    integer = lambda n: type(n) is int and 0 <= n <= 9007199254740991
    if (not isinstance(source_sha, str) or len(source_sha) != 64 or any(c not in '0123456789abcdef' for c in source_sha)
        or not isinstance(value, dict) or value.get('inventoryVersion') not in (3, 4)
        or value.get('sourceSha256') != source_sha or not integer(value.get('pageCount'))
        or not 1 <= value['pageCount'] <= 10000 or not isinstance(value.get('pages'), list)
        or len(value['pages']) != value['pageCount'] or not isinstance(value.get('images'), list)
        or not isinstance(value.get('gaps'), list)):
        return False
    v4 = value['inventoryVersion'] == 4
    if not v4 and value.get('scanComplete') is not True: return False
    identity = lambda location: hashlib.sha256((source_sha + ':' + location).encode()).hexdigest()
    seen = set()
    for image in value['images']:
        if not isinstance(image, dict): return False
        number, location = image.get('pageNumber'), image.get('structuralPath')
        if (not integer(number) or not 1 <= number <= value['pageCount'] or not isinstance(location, str)
            or not location.startswith(f'page[{number}]/') or image.get('sourceLocation') != f'page[{number}]'
            or image.get('elementId') != 'pdf-image-' + identity(location) or image['elementId'] in seen
            or image.get('imageMaskStatus') not in ('absent', 'false', 'true', 'invalid')
            or image.get('regionStatus') not in ('known', 'unknown', 'outside_crop')): return False
        seen.add(image['elementId'])
    for number, page in enumerate(value['pages'], 1):
        if not isinstance(page, dict): return False
        images = [i for i in value['images'] if i['pageNumber'] == number and i['regionStatus'] != 'outside_crop']
        full = not v4 or page.get('scanStatus') == 'complete'
        candidate = page.get('scanCandidateEvidence') is not None
        if candidate and (full or page.get('scanEvidence') is not None): return False
        if (page.get('pageNumber') != number or page.get('sourceLocation') != f'page[{number}]'
            or page.get('elementId') != 'pdf-page-' + identity(f'page[{number}]')
            or page.get('reviewScope') != 'whole_physical_page' or page.get('componentCoverage') != 'unknown'
            or type(page.get('scanPage')) is not bool or type(page.get('appearanceRequired')) is not bool
            or not integer(page.get('imageCount')) or page['imageCount'] != len(images)
            or not integer(page.get('vectorPaintOperations')) or v4 and not integer(page.get('textShowingOperations'))
            or page.get('vectorReviewSuggested') != (page['vectorPaintOperations'] > 0)
            or page['appearanceRequired'] != (bool(images) and not page['scanPage'] and not candidate)
            or page.get('appearanceStatus') != ('pending' if page['appearanceRequired'] else 'not_required')): return False
        basis = 'inventory_incomplete' if not full else 'page_scan_ocr_route' if page['scanPage'] else 'independent_raster_images' if images else 'no_visual_components_detected'
        if page.get('appearanceBasis') != basis: return False
        if v4:
            if (page.get('scanStatus') not in ('complete', 'partial', 'not_started') or not integer(page.get('operationsSeen'))
                or page.get('vectorPresence') != ('present' if page['vectorPaintOperations'] else 'absent' if full else 'unknown')
                or not full and page['scanPage']
                or page['scanStatus'] == 'not_started' and (images or page['operationsSeen'] or page['vectorPaintOperations'] or page['textShowingOperations'])): return False
        for box in (page.get('mediaBox'), page.get('cropBox')):
            if (not isinstance(box, list) or len(box) != 4 or any(type(n) not in (int, float) or not math.isfinite(n) for n in box)
                or box[0] >= box[2] or box[1] >= box[3]): return False
        if type(page.get('rotation')) is not int or page['rotation'] % 90: return False
        try:
            if page['scanPage'] or candidate:
                proof = page.get('scanCandidateEvidence') if candidate else page.get('scanEvidence')
                if not isinstance(proof, dict) or not isinstance(proof.get('maskElementIds'), list): return False
                ids = [proof.get('baseElementId'), *proof['maskElementIds']]
                if any(not isinstance(i, str) for i in ids) or len(set(ids)) != len(ids) or len(ids) != len(images): return False
                def polygon(points):
                    return (isinstance(points, list) and len(points) >= 3 and all(isinstance(p, (list, tuple)) and len(p) == 2
                        and all(type(n) in (int, float) and math.isfinite(n) for n in p) for p in points)
                        and abs(_signed_area(points)) > 1e-12)
                if any(i['elementId'] not in ids or i.get('regionStatus') != 'known' or i.get('role') != ('page_scan_candidate' if candidate else 'page_scan')
                    or not polygon(i.get('visiblePolygon')) for i in images): return False
                base = next(i for i in images if i['elementId'] == proof['baseElementId'])
                if base['imageMaskStatus'] not in ('absent', 'false'): return False
                points = base['visiblePolygon']; x0, y0, x1, y1 = page['cropBox']
                crop = [(x0,y0), (x1,y0), (x1,y1), (x0,y1)]
                xs, ys = zip(*points)
                if not _polygon_contains(crop, points) or not _polygon_contains(points, points): return False
                if any(v + 1e-12 < .95 for v in (abs(_signed_area(points))/((x1-x0)*(y1-y0)),
                    (max(xs)-min(xs))/(x1-x0), (max(ys)-min(ys))/(y1-y0))): return False
                if any(i is not base and (i['imageMaskStatus'] != 'true' or not _polygon_contains(i['visiblePolygon'], i['visiblePolygon'])
                    or not _polygon_contains(points, i['visiblePolygon'])) for i in images): return False
            elif page.get('scanEvidence') is not None: return False
        except (KeyError, TypeError, ValueError, ZeroDivisionError, StopIteration): return False
    if v4:
        complete = all(p['scanStatus'] == 'complete' for p in value['pages'])
        status = 'complete' if complete else 'partial' if any(p['scanStatus'] != 'not_started' for p in value['pages']) else 'not_started'
        if type(value.get('scanComplete')) is not bool or value['scanComplete'] != complete or value.get('scanStatus') != status: return False
    return True
