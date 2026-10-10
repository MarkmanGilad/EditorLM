"""Version-bound OCR review recipes. No rendering, networking or state writes."""
import math
import re


def valid_recipe(value, binding, page, rotation=None):
    if not isinstance(value, dict) or set(value) != {'kind', 'version', 'sourceBinding', 'page', 'rotationApplied', 'canvas'}:
        return False
    if value['kind'] != 'source-page' or type(value['version']) is not int or value['version'] != 1:
        return False
    if not isinstance(binding, dict) or not isinstance(binding.get('sourceSha256'), str) or not re.fullmatch('[a-f0-9]{64}', binding['sourceSha256']):
        return False
    if value['sourceBinding'] != binding or type(value['page']) is not int or value['page'] != page or page < 1:
        return False
    turn = value['rotationApplied']
    if type(turn) is not int or turn not in (0, 90, 180, 270) or rotation is not None and turn != rotation:
        return False
    canvas = value['canvas']
    if not isinstance(canvas, dict) or set(canvas) != {'width', 'height', 'basis'}:
        return False
    return (canvas['basis'] in ('pdf-crop-intrinsic-rotation', 'image-exif-frame')
        and all(type(canvas[k]) in (int, float) and math.isfinite(canvas[k]) and canvas[k] > 0 for k in ('width', 'height')))


def page_canvases(original, pages, frames=None):
    """Read canvas sizes without drawing or decoding another copy of a frame."""
    if frames is not None:
        return {n: dict(width=frames[n-1].width, height=frames[n-1].height, basis='image-exif-frame') for n in pages}
    import contextlib
    import pypdfium2 as pdfium
    with pdfium.PdfDocument(str(original)) as doc:
        result = {}
        for n in pages:
            with contextlib.closing(doc[n-1]) as page:
                width, height = page.get_size()
                result[n] = dict(width=width, height=height, basis='pdf-crop-intrinsic-rotation')
        return result


def prepare_recipe(structure, binding, page, canvas):
    """Normalize Azure boxes on the oriented canvas; preserve raw polygons."""
    rotation = (-int(round(structure['angle']/90))*90) % 360
    aligned = abs((canvas['width']/canvas['height'])/(structure['width']/structure['height'])-1) < .02
    recipe = dict(kind='source-page', version=1, sourceBinding=dict(binding), page=page,
                  rotationApplied=rotation, canvas=canvas)
    if not valid_recipe(recipe, binding, page):
        raise ValueError('invalid_ocr_review_recipe')
    structure['reviewImageGeometry'] = dict(coordinateSpace='review_page_normalized',
        rotationApplied=rotation, canvas=canvas, aligned=aligned)
    if not aligned:
        structure['reviewReasons'] = sorted(set(structure['reviewReasons']) | {'layout-image-alignment-review'})
    for region in structure['lowConfidenceRegions']:
        # Never expose a raw-provider box as a crop of the review canvas.
        region.pop('bbox', None)
        region.pop('crop', None)
        polygon = region.get('polygon')
        if not aligned or not isinstance(polygon, list) or len(polygon) != 8 or any(type(v) not in (int,float) or not math.isfinite(v) for v in polygon):
            continue
        points = []
        for k in range(0,8,2):
            u,v = polygon[k]/structure['width'], polygon[k+1]/structure['height']
            points.append((1-v,u) if rotation==90 else (1-u,1-v) if rotation==180 else (v,1-u) if rotation==270 else (u,v))
        xs,ys = zip(*points)
        crop = dict(left=max(0,min(xs)), top=max(0,min(ys)), right=min(1,max(xs)), bottom=min(1,max(ys)))
        if crop['left'] < crop['right'] and crop['top'] < crop['bottom']:
            region['crop'] = crop
            region['coordinateSpace'] = 'review_page_normalized'
    return recipe
