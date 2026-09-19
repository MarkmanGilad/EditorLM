#!/usr/bin/env python3
"""Read-only source viewing. Only the disposable render cache may be changed."""
import argparse
import contextlib
import hashlib
import io
from importlib.metadata import version as package_version
import json
import math
import os
from pathlib import Path
import re
import shutil
import sys
import time
import tempfile
import warnings

from project_layout import existing_project_path, require_evidence_source
from runtime_guard import verify_managed_runtime
from visual_source_contract import valid_visual_map, valid_docx_mapping
from source_state import validate_source_registry, source_content_binding

VERSION = 6
CACHE_BYTES = 256_000_000
IMAGE_BYTES = 4_000_000
TOTAL_BYTES = 7_000_000
BITMAP_PIXELS = 20_000_000
FULL = dict(left=0, top=0, right=1, bottom=1)


class RenderError(Exception):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def fail(code, message):
    raise RenderError(code, message)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def json_bytes(value):
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(',', ':')).encode()


def integer(value, low, high, name):
    if type(value) is not int or not low <= value <= high:
        fail('invalid_render_request', f'{name} must be an integer from {low} to {high}.')
    return value


def checked_crop(value):
    if not isinstance(value, dict) or set(value) != set(FULL):
        fail('invalid_crop', 'crop requires left, top, right and bottom.')
    if any(type(v) not in (int, float) or not math.isfinite(v) for v in value.values()):
        fail('invalid_crop', 'Crop coordinates must be finite numbers.')
    if not (0 <= value['left'] < value['right'] <= 1 and 0 <= value['top'] < value['bottom'] <= 1):
        fail('invalid_crop', 'Crop must have positive area inside the page (0–1).')
    return value


def inside(path, root):
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        fail('unsafe_render_path', 'A render path escapes its allowed directory.')
    return path


def managed_path(root, relative):
    if not isinstance(relative, str) or not relative.startswith('.editorlm/processed/'):
        fail('invalid_ocr_state', 'OCR image and state must be under .editorlm/processed/.')
    path = existing_project_path(root, relative)
    return inside(path, root / '.editorlm/processed')


class Source:
    def __init__(self, root, request, page):
        self.root = root
        self.source = require_evidence_source(root, request['source'])
        registry = existing_project_path(root, '.editorlm/state/source-registry.json')
        records = validate_source_registry(json.loads(registry.read_text(encoding='utf-8')))['sources']
        if self.source not in records:
            fail('source_not_registered', 'Register this source before viewing it.')
        record = records[self.source]
        self.registered = record.get('sourceSha256')
        if self.registered is not None and (not isinstance(self.registered, str) or not re.fullmatch('[a-f0-9]{64}', self.registered)):
            fail('invalid_source_version', 'Registered source fingerprint is invalid.')
        self.tracked = []
        self.current = None
        self.current_error = None
        self.original = None
        try:
            self.original = existing_project_path(root, self.source)
            inside(self.original, root / 'sources')
            self.current = digest(self.original)
        except OSError:
            self.current_error = 'Current source is unavailable.'
        mode = request.get('mode', 'auto')
        self.origin = 'current_source'
        self.rotation = 0
        self.image_path = None
        self.asset = None
        self.pptx = self.original is not None and self.original.suffix.lower() == '.pptx'
        self.docx = self.original is not None and self.original.suffix.lower() == '.docx'
        self.xlsx = self.original is not None and self.original.suffix.lower() == '.xlsx'
        self.cache_entries = []
        self.retained_review = None
        if 'review_element_id' in request:
            self.load_review(record, request)
            return
        if 'asset_id' in request:
            self.load_asset(record, request)
            return
        if mode == 'review' and (self.pptx or self.docx or self.xlsx):
            fail('rendered_page_not_found', 'Use auto or current for the current Office source; no stored review snapshot was requested.')
        if mode != 'current' and not self.pptx and not self.docx and not self.xlsx:
            pending = record.get('ocrPending') or {}
            processed = record.get('lastProcessed') or {}
            manifest = None
            if pending.get('reviewQueuePath'):
                pointer = pending['reviewQueuePath'].rsplit('/', 1)[0] + '/manifest.json'
            else:
                pointer = processed.get('ocrManifestPath')
            if not pointer and processed.get('locationMapPath'):
                map_path = managed_path(root, processed['locationMapPath'])
                self.track(map_path)
                location = json.loads(map_path.read_text(encoding='utf-8'))
                if location.get('sourcePath') != self.source:
                    fail('invalid_ocr_state', 'Location map belongs to another source.')
                pointer = location.get('ocrManifestPath')
            if pointer:
                try:
                    manifest_path = managed_path(root, pointer)
                    self.track(manifest_path)
                    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
                except OSError:
                    fail('invalid_ocr_state', 'The registered OCR manifest is unavailable. Restore the OCR state; do not substitute the current source.')
                if manifest.get('sourceBinding') != source_content_binding(record):
                    fail('stale_ocr_state', 'OCR snapshot belongs to another source identity or content version.')
                if manifest.get('sourcePath') != self.source:
                    fail('invalid_ocr_state', 'OCR manifest belongs to another source.')
                rows = [p for p in manifest.get('pages', []) if p.get('page') == page]
                if len(rows) > 1:
                    fail('invalid_ocr_state', 'Duplicate OCR page identity.')
                entry = rows[0] if rows else {}
                if entry.get('imagePath'):
                    try:
                        self.image_path = managed_path(root, entry['imagePath'])
                        self.track(self.image_path)
                    except OSError:
                        fail('rendered_page_not_found', 'The OCR snapshot is unavailable. Do not substitute the current source.')
                    self.origin = 'ocr_snapshot'
                    self.rotation = entry.get('rotationApplied', 0)
                    if self.rotation not in (0, 90, 180, 270):
                        fail('invalid_ocr_state', 'Invalid OCR rotation.')
                    self.sha = manifest.get('sourceFingerprint')
            if mode == 'review' and not self.image_path:
                fail('rendered_page_not_found', 'No OCR snapshot exists for this page. Do not substitute the current source.')
        if self.origin == 'current_source':
            if self.current is None:
                fail('source_unavailable', 'Current source is unavailable.')
            self.sha = self.current
        if not isinstance(self.sha, str) or not re.fullmatch('[a-f0-9]{64}', self.sha):
            fail('invalid_source_version', 'The represented source has no reliable SHA-256 identity.')
        if request.get('source_sha256') not in (None, self.sha):
            fail('source_version_mismatch', 'The requested source version does not match the represented image.')
        if self.original and self.current:
            self.tracked.append((self.original, self.current))
        self.path = self.image_path or self.original
        self.pdf = self.origin == 'current_source' and self.path.suffix.lower() == '.pdf'
        if not self.pdf and not self.pptx and not self.docx and not self.xlsx and self.path.suffix.lower() not in ('.png', '.jpg', '.jpeg', '.bmp', '.tif', '.tiff', '.webp'):
            fail('unsupported_render_format', 'Viewing supports PDF and registered OCR image formats only.')

    def load_review(self, record, request):
        """Resolve only committed occurrence evidence, never a caller PDF path."""
        processed = record.get('lastProcessed') or {}
        if not (self.docx or self.xlsx) or self.current is None or self.current != self.registered or processed.get('sourceSha256') != self.current:
            fail('source_version_mismatch', 'Retained review requires its unchanged registered Office source.')
        if request.get('source_sha256') != self.current or request.get('location_map_sha256') != processed.get('locationMapSha256'):
            fail('source_version_mismatch', 'Retained review source or location-map version changed.')
        try:
            location_path = managed_path(self.root, processed.get('locationMapPath'))
            self.track(location_path)
            location = json.loads(location_path.read_text(encoding='utf-8'))
            if (self.tracked[-1][1] != processed.get('locationMapSha256') or not valid_visual_map(location)
                    or location.get('sourcePath') != self.source or location.get('sourceSha256') != self.current
                    or location.get('canonicalTextSha256') != processed.get('canonicalTextSha256')):
                fail('invalid_visual_state', 'Retained review locations are changed or invalid.')
            canonical = managed_path(self.root, processed.get('parsedTextPath'))
            self.track(canonical)
            if self.tracked[-1][1] != processed.get('canonicalTextSha256'):
                fail('invalid_visual_state', 'Canonical publication changed since this review.')
            matches = [o for a in location['visualAssets'] for o in a['occurrences'] if o['elementId'] == request['review_element_id']]
            if len(matches) != 1 or matches[0].get('review', {}).get('status') not in ('reviewed', 'not_material'):
                fail('retained_review_unavailable', 'This occurrence has no completed review with retained evidence.')
            item = matches[0]; mapping = item['review'].get('mapping')
            if not valid_docx_mapping(mapping, item, self.current):
                fail('invalid_visual_state', 'Retained evidence belongs to a different occurrence or context.')
            embedded = mapping['method'] == 'embedded_image'
            evidence_path = managed_path(self.root, mapping['assetPath' if embedded else 'derivativePath'])
            self.track(evidence_path)
            expected_sha = mapping['assetSha256' if embedded else 'derivativeSha256']
            if self.tracked[-1][1] != expected_sha or evidence_path.stat().st_size > 128_000_000:
                fail('retained_review_unavailable', 'The recorded visual evidence is damaged; restore it before viewing.')
            if embedded:
                if 'page' in request:
                    fail('invalid_render_request', 'Embedded image evidence has no derivative page selector.')
                self.review_page = 1
                self.image_path = evidence_path
            else:
                manifest_path = managed_path(self.root, mapping['manifestPath'])
                self.track(manifest_path)
                state = json.loads(manifest_path.read_text(encoding='utf-8'))
                pages = state.get('pages')
                if (self.tracked[-1][1] != mapping['manifestSha256'] or state.get('sourceSha256') != self.current
                        or state.get('identity', {}).get('sourceSha256') != self.current
                        or state.get('identity', {}).get('kind') != ('calc-pdf' if self.xlsx else 'writer-pdf')
                        or state.get('derivativeId') != mapping['derivativeId'] or state.get('pdfSha256') != expected_sha
                        or not isinstance(pages, list) or mapping['pageEnd'] > len(pages)
                        or any(not isinstance(p, dict) or type(p.get('page')) is not int or p['page'] != i for i, p in enumerate(pages, 1))):
                    fail('retained_review_unavailable', 'The recorded derivative manifest does not match its source or page range.')
                selected = request.get('page')
                if selected is None:
                    if mapping['pageStart'] != mapping['pageEnd']:
                        fail('invalid_page', 'Select one derivative page within the recorded review range.')
                    selected = mapping['pageStart']
                self.review_page = integer(selected, mapping['pageStart'], mapping['pageEnd'], 'page')
            self.sha = self.current
            self.path = evidence_path
            self.pdf = not embedded
            self.origin = 'retained_visual_evidence'
            self.retained_review = dict(reviewElementId=item['elementId'], sourceLocation=item['sourceLocation'],
                contextSha256=item['contextSha256'], evidenceSha256=expected_sha, reviewBasis=mapping['basis'],
                locationMapSha256=processed['locationMapSha256'], canonicalTextSha256=processed['canonicalTextSha256'],
                reviewStatus=item['review']['status'],
                retainedEvidence=True, mappingStatus='verified',
                unitKind=item['unitKind'] if embedded else ('calc-page' if self.xlsx else 'writer-page'),
                locationBasis='Recorded original logical location; a derivative page is not an original source page.',
                reviewRegion=mapping.get('crop'),
                **({'page': None, 'assetId': mapping['assetId']} if embedded else {'derivativePage': self.review_page, 'reviewPageStart': mapping['pageStart'], 'reviewPageEnd': mapping['pageEnd']}))
            self.tracked.append((self.original, self.current))
        except (OSError, ValueError, KeyError, TypeError):
            fail('retained_review_unavailable', 'Recorded review evidence is missing or invalid. Restore it; a fresh render is not substituted.')

    def load_asset(self, record, request):
        processed = record.get('lastProcessed') or {}
        if self.current is None or self.current != self.registered or processed.get('sourceSha256') != self.current:
            fail('source_version_mismatch', 'Extract the current source before viewing its visual assets.')
        if request.get('source_sha256') != self.current:
            fail('source_version_mismatch', 'Asset viewing requires the current source SHA-256.')
        location_path = managed_path(self.root, processed.get('locationMapPath'))
        self.track(location_path)
        location = json.loads(location_path.read_text(encoding='utf-8'))
        if (self.tracked[-1][1] != processed.get('locationMapSha256') or not valid_visual_map(location)
                or location.get('sourcePath') != self.source or location.get('sourceSha256') != self.current):
            fail('invalid_visual_state', 'Visual asset locations are missing, changed or stale. Re-extract this source.')
        matches = [a for a in location['visualAssets'] if a['id'] == request['asset_id']]
        if len(matches) != 1:
            fail('visual_asset_not_found', 'This asset does not belong to the registered source version.')
        asset = matches[0]
        if asset.get('renderOnly'):
            if location.get('format') == 'excel':
                fail('unsupported_visual_asset', 'This XLSX occurrence requires a verified chart/object rendering route. View its Calc derivative page and identify the original sheet/anchor; stored XML labels are not a visual rendering.')
            fail('unsupported_visual_asset', 'View this registered candidate in its Writer derivative and identify the source occurrence.' if location.get('format') == 'docx' else 'View this registered candidate by its slide number.' if location.get('format') == 'pptx' else 'Decide this occurrence from its cell context; it has no viewable image.')
        asset_path = inside(location_path.parent / asset['path'], location_path.parent)
        self.track(asset_path)
        if self.tracked[-1][1] != asset['sha256'] or asset_path.stat().st_size != asset['sizeBytes']:
            fail('invalid_visual_state', 'Visual asset bytes changed. Re-extract this source.')
        if asset['mimeType'] == 'image/svg+xml':
            fail('unsupported_visual_asset', 'SVG visual review requires an available verified safe Draw renderer.')
        from PIL import Image
        with Image.open(asset_path) as image:
            if image.format != {'image/png': 'PNG', 'image/jpeg': 'JPEG'}[asset['mimeType']]:
                fail('invalid_visual_state', 'Visual asset MIME does not match its decoded image.')
            image.verify()
        self.asset = asset
        self.sha = self.current
        self.origin = 'visual_asset'
        self.path = self.image_path = asset_path
        self.pdf = False
        self.tracked.append((self.original, self.current))

    def track(self, path):
        self.tracked.append((path, digest(path)))

    def verify(self):
        for path, sha in self.tracked:
            try:
                current = digest(path)
            except OSError:
                current = None
            if current != sha:
                fail('source_changed_during_render', 'An input changed during viewing. Retry with its current version.')
        if self.current is None:
            try:
                existing_project_path(self.root, self.source)
            except OSError:
                return
            fail('source_changed_during_render', 'The previously unavailable source changed during viewing. Retry.')

    def metadata(self):
        def match(a, b):
            return 'unknown' if a is None or b is None else ('match' if a == b else 'mismatch')
        result = dict(source=self.source, sourceSha256=self.sha, origin=self.origin,
                    currentSourceSha256=self.current, registeredSourceSha256=self.registered,
                    representedMatchesCurrent=match(self.sha, self.current),
                    representedMatchesRegistered=match(self.sha, self.registered),
                    currentMatchesRegistered=match(self.current, self.registered),
                    currentSourceError=self.current_error)
        if self.retained_review:
            return {**result, **self.retained_review}
        if self.asset:
            result.update(assetId=self.asset['id'], assetSha256=self.asset['sha256'], page=None,
                          unitKind=self.asset['occurrences'][0]['unitKind'],
                          occurrenceCount=len(self.asset['occurrences']))
            if self.docx or self.xlsx:
                result.update(visualFidelity='embedded_image_only', mappingStatus='unresolved',
                    locationBasis='Shared original image bytes; identify the occurrence and inspect source crop, transform and layout separately.')
            if self.xlsx:
                result.update(occurrences=[dict(elementId=o['elementId'], sourceLocation=o['sourceLocation'])
                                           for o in self.asset['occurrences']],
                              anchorBasis='Original worksheet anchor; not verified full object bounds or a printed page.')
        if self.pptx:
            result.update(unitKind='slide', officeRendererVersion=getattr(self, 'office_version', None), renderer='impress', visualFidelity='limited')
        if (self.docx or self.xlsx) and not self.asset:
            result.update(unitKind='calc-page' if self.xlsx else 'writer-page', renderer='calc' if self.xlsx else 'writer', officeRendererVersion=self.office_version,
                          visualFidelity='limited', derivative=self.derivative,
                          locationBasis='Temporary Calc derivative of stored results; cite original sheet/anchor. Hidden sheets are exposed; clipped cell text is not complete cell content.' if self.xlsx else 'Temporary Writer derivative page; cite the original DOCX logical location.', mappingStatus='unresolved')
        return result


def render_region(source, page_number, crop, rotation, edge):
    from PIL import Image, ImageOps, ImageSequence
    if source.pdf:
        import pypdfium2 as pdfium
        with pdfium.PdfDocument(str(source.path)) as doc:
            if page_number > len(doc):
                fail('invalid_page', 'Page is outside this PDF.')
            with contextlib.closing(doc[page_number - 1]) as page:
                width, height = page.get_size()
                if rotation in (90, 270):
                    width, height = height, width
                scale = edge / max(width * (crop['right'] - crop['left']), height * (crop['bottom'] - crop['top']))
                full_w, full_h = math.ceil(width * scale), math.ceil(height * scale)
                x0, y0 = math.floor(crop['left'] * full_w), math.floor(crop['top'] * full_h)
                x1, y1 = math.ceil(crop['right'] * full_w), math.ceil(crop['bottom'] * full_h)
                if (x1 - x0) * (y1 - y0) > BITMAP_PIXELS:
                    fail('render_bitmap_limit', 'Crop exceeds the working bitmap limit. Request a smaller output.')
                # render() ceils each crop margin * scale. A quarter-pixel
                # inward bias prevents floating point overshoot at integers.
                margins = tuple(max(0, n - 0.25) / scale for n in (x0, full_h-y1, full_w-x1, y0))
                with contextlib.closing(page.render(scale=scale, rotation=rotation, crop=margins, draw_annots=True)) as bitmap:
                    image = bitmap.to_pil().convert('RGB')
                base_w, base_h = width, height
                unit = 'pdf_canvas_unit'
                limited = False
                # Outward rounding is not a meaningful loss of detail and must
                # not trigger the agent's request for a narrower crop.
                reduced = max(image.size) > edge + 2
                if reduced:
                    factor = edge / max(image.size)
                    resized = image.resize((max(1, round(image.width*factor)), max(1, round(image.height*factor))), Image.Resampling.LANCZOS)
                    scale *= factor
                    image.close()
                    image = resized
    else:
        with Image.open(source.path) as raw:
            target = 1 if source.image_path else page_number
            image = None
            for index, frame in enumerate(ImageSequence.Iterator(raw), 1):
                if index == target:
                    # Pillow's decompression-bomb protection bounds decoding;
                    # the render budget applies to the requested output below.
                    image = ImageOps.exif_transpose(frame.copy()).convert('RGB')
                    break
            if image is None:
                fail('invalid_page', 'Frame is outside this image.')
        oriented = image.rotate(-(rotation-source.rotation), expand=True)
        image.close()
        image = oriented
        base_w, base_h = full_w, full_h = image.size
        x0, y0 = math.floor(crop['left']*full_w), math.floor(crop['top']*full_h)
        x1, y1 = math.ceil(crop['right']*full_w), math.ceil(crop['bottom']*full_h)
        crop_w, crop_h = x1-x0, y1-y0
        scale = min(1, edge / max(crop_w, crop_h))
        output_size = (max(1, round(crop_w*scale)), max(1, round(crop_h*scale)))
        if output_size[0] * output_size[1] > BITMAP_PIXELS:
            image.close()
            fail('render_bitmap_limit', 'Crop output exceeds the working bitmap limit. Request a smaller output.')
        region = image.crop((x0, y0, x1, y1))
        image.close()
        image = region
        limited = edge > max(image.size)
        reduced = scale < 1
        if reduced:
            resized = image.resize(output_size, Image.Resampling.LANCZOS)
            image.close()
            image = resized
        unit = 'base_image_pixel'
    meta = dict(page=page_number, rotation=rotation, crop=crop,
                effectiveCrop=dict(left=x0/full_w, top=y0/full_h, right=x1/full_w, bottom=y1/full_h),
                pixelBox=[x0, y0, x1, y1], baseWidth=base_w, baseHeight=base_h,
                width=image.width, height=image.height, scale=scale, scaleUnit=unit,
                requestedLongEdgePx=edge, reduced=reduced, reductionReasons=['target_size'] if reduced else [],
                detailLimited=limited)
    if getattr(source, 'pptx', False):
        meta.update(unitKind='slide', unitIndex=page_number)
    if (getattr(source, 'docx', False) or getattr(source, 'xlsx', False)) and not source.asset and (not getattr(source, 'retained_review', None) or source.pdf):
        meta.update(unitKind='calc-page' if source.xlsx else 'writer-page', unitIndex=page_number, derivativePage=page_number)
    return image, meta


def prepare_presentation(source, cache):
    """Called under the existing render-cache lock; one derivative per source/version."""
    from office_renderer import PresentationRenderer
    def office_fail(code):
        fail(code, 'Presentation rendering is unavailable or unsafe, or slide mapping failed. Keep this source partial; inspect the diagnostic code.')
    renderer = PresentationRenderer(cache.parent, office_fail)
    identity = dict(kind='impress-pdf', version=2, sourceSha256=source.sha, renderer=renderer.version, options=renderer.OPTIONS, themePolicy=renderer.theme_policy)
    key = hashlib.sha256(json_bytes(identity)).hexdigest()
    name = f'{source.sha[:12]}/{key}'
    entry = cache/name
    pdf, manifest = entry/'slides.pdf', entry/'office.json'
    if manifest.exists():
        state = json.loads(manifest.read_text(encoding='utf-8'))
        if state.get('identity') != identity or not pdf.is_file() or digest(pdf) != state.get('sha256'):
            fail('render_cache_corrupt', 'Presentation derivative changed. Remove its disposable cache and retry.')
    else:
        with tempfile.TemporaryDirectory(prefix='.office-', dir=cache) as temporary:
            output = renderer.render(source.original, Path(temporary))
            state = dict(identity=identity, sha256=digest(output))
            source.verify()
            state_bytes = json_bytes(state)
            # The temporary output already occupies its bytes; reserve the small manifest.
            prune(cache, len(state_bytes), protected_extra=[name])
            entry.mkdir(parents=True, exist_ok=True)
            output.replace(pdf)
            manifest.write_bytes(state_bytes)
    source.path, source.pdf = pdf, True
    source.office_version = renderer.version
    source.cache_entries = [name]
    source.track(pdf)


def prepare_document(source, cache):
    """Cache a Writer/Calc derivative by source, renderer options and font bytes."""
    from office_renderer import DocumentRenderer, SpreadsheetRenderer, document_font_environment
    def office_fail(code):
        fail(code, 'Office rendering is unavailable or unsafe. Keep source mapping unresolved and inspect the diagnostic code.')
    renderer = (SpreadsheetRenderer if source.xlsx else DocumentRenderer)(cache.parent, office_fail)
    fonts = document_font_environment()
    environment = renderer.environment()
    identity = dict(kind='calc-pdf' if source.xlsx else 'writer-pdf', version=2 if source.xlsx else 6, sourceSha256=source.sha, renderer=renderer.version,
                    options=renderer.OPTIONS, fontEnvironment=fonts, rendererEnvironment=environment)
    key = hashlib.sha256(json_bytes(identity)).hexdigest()
    name = f'{source.sha[:12]}/{key}'
    entry = cache / name
    pdf, manifest = entry / 'document.pdf', entry / 'office.json'
    if manifest.exists():
        state = json.loads(manifest.read_text(encoding='utf-8'))
        if state.get('identity') != identity or not pdf.is_file() or digest(pdf) != state.get('pdfSha256'):
            fail('render_cache_corrupt', 'Office derivative changed. Remove its disposable cache and retry.')
    else:
        with tempfile.TemporaryDirectory(prefix='.writer-', dir=cache) as temporary:
            report = renderer.render(source.original, Path(temporary))
            if report['fontEnvironment'] != fonts or report['sourceSha256'] != source.sha or report['rendererEnvironment'] != environment:
                fail('source_changed_during_render', 'Office source or font environment changed; retry.')
            output = Path(report.pop('path'))
            state = dict(identity=identity, **report)
            source.verify()
            state_bytes = json_bytes(state)
            prune(cache, len(state_bytes), protected_extra=[name])
            entry.mkdir(parents=True, exist_ok=True)
            output.replace(pdf)
            manifest.write_bytes(state_bytes)
    source.path, source.pdf = pdf, True
    source.origin = 'calc_derivative' if source.xlsx else 'writer_derivative'
    source.office_version = renderer.version
    source.derivative = dict(id=state['derivativeId'], sha256=state['pdfSha256'],
        path=pdf.relative_to(source.root).as_posix(), pageCount=len(state['pages']),
        fontEnvironmentSha256=hashlib.sha256(json_bytes(fonts)).hexdigest())
    source.cache_entries = [name]
    source.track(pdf); source.track(manifest)


def encode(image, meta, mime, limit):
    from PIL import Image
    while True:
        output = io.BytesIO()
        image.save(output, format='JPEG' if mime == 'image/jpeg' else 'PNG', **({'quality': 85} if mime == 'image/jpeg' else {}))
        data = output.getvalue()
        if len(data) <= limit:
            meta.update(width=image.width, height=image.height, mimeType=mime)
            image.close()
            return data
        if max(image.size) <= 256:
            image.close()
            fail('render_payload_limit', 'Request fewer close-ups or a narrower region.')
        factor = max(256 / max(image.size), 0.8)
        resized = image.resize((max(1, int(image.width*factor)), max(1, int(image.height*factor))), Image.Resampling.LANCZOS)
        meta['scale'] *= resized.width/image.width
        meta['reduced'] = True
        if 'payload_limit' not in meta['reductionReasons']:
            meta['reductionReasons'].append('payload_limit')
        image.close()
        image = resized


def alive(pid):
    if type(pid) is not int or pid < 1:
        return False
    if os.name == 'nt':
        import ctypes
        from ctypes import wintypes
        api = ctypes.WinDLL('kernel32', use_last_error=True)
        api.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        api.OpenProcess.restype = wintypes.HANDLE
        handle = api.OpenProcess(0x1000, False, pid)
        if not handle:
            return ctypes.get_last_error() == 5
        code = wintypes.DWORD()
        api.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        api.CloseHandle.argtypes = [wintypes.HANDLE]
        try:
            return bool(api.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259
        finally:
            api.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


@contextlib.contextmanager
def cache_lock(cache):
    lock_path = inside(cache / '.lock', cache)
    with lock_path.open('a+b') as stream:
        if stream.tell() == 0:
            stream.write(b'0')
            stream.flush()
        stream.seek(0)
        if os.name == 'nt':
            import msvcrt
            deadline = time.monotonic() + 100
            while True:
                try:
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    if time.monotonic() >= deadline:
                        fail('render_cache_busy', 'Render cache is busy. Retry shortly.')
                    time.sleep(0.05)
        else:
            import fcntl
            fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            stream.seek(0)
            if os.name == 'nt':
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


def cache_files(cache):
    result = []
    for directory, dirs, files in os.walk(cache, followlinks=False):
        for name in dirs + files:
            target = Path(directory) / name
            if target.is_symlink() or (hasattr(target, 'is_junction') and target.is_junction()):
                fail('unsafe_render_path', 'Render cache cannot contain links or junctions.')
            inside(target, cache)
        result.extend(Path(directory) / name for name in files)
    return result


def prune(cache, reserve=0, protected_extra=()):
    files = cache_files(cache)
    protected = set(protected_extra)
    for lease in cache.glob('.leases/*.json'):
        try:
            state = json.loads(lease.read_text())
            if alive(state['pid']):
                protected.update(state['entries'])
            else:
                lease.unlink(missing_ok=True)
        except FileNotFoundError:
            pass  # TS finished reading and released this lease.
    entries = sorted((p for p in cache.glob('*/*') if p.is_dir() and re.fullmatch('[a-f0-9]{12}', p.parent.name)),
                     key=lambda p: p.stat().st_mtime)
    total = 0
    for path in files:
        try:
            total += path.stat().st_size
        except FileNotFoundError:
            pass  # A completed TS reader may remove its own lease concurrently.
    for entry in entries:
        if total + reserve <= CACHE_BYTES:
            break
        if entry.relative_to(cache).as_posix() in protected:
            continue
        size = sum(p.stat().st_size for p in entry.rglob('*') if p.is_file())
        inside(entry, cache)
        shutil.rmtree(entry)
        total -= size
        if not any(entry.parent.iterdir()):
            entry.parent.rmdir()
    if total + reserve > CACHE_BYTES:
        fail('render_cache_limit', 'Active render entries prevent cache allocation. Retry after current views finish.')


def contact_sheet(source, start, end):
    from PIL import Image, ImageDraw, ImageFont
    count = end-start+1
    cols, rows = min(3, count), math.ceil(count/3)
    width, height = cols*600, rows*540+80
    sheet = Image.new('RGB', (width, height), 'white')
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default(size=26)
    label = 'Slide' if getattr(source, 'pptx', False) else 'Writer page' if getattr(source, 'docx', False) else 'Calc page' if getattr(source, 'xlsx', False) else 'Page'
    source_label = f'Source {source.sha[:12]} | {label.lower()}s {start}-{end}'
    draw.text((12, 12), source_label, font=font, fill='black')
    cells = []
    try:
        for i, number in enumerate(range(start, end+1)):
            image, _ = render_region(source, number, FULL, 0, 470)
            image.thumbnail((580, 470))
            x, y = (i % cols)*600, 80+(i//cols)*540
            sheet.paste(image, (x+(600-image.width)//2, y+45))
            image.close()
            draw.text((x+15, y+5), f'{label} {number}', font=font, fill='black')
            cells.append(dict(page=number, source=source.source, sourceSha256=source.sha,
                              box=dict(left=x/width, top=y/height, right=(x+600)/width, bottom=(y+540)/height)))
        meta = dict(page=None, pages=list(range(start, end+1)), cells=cells, rotation=0, crop=FULL,
                    scale=1, scaleUnit='sheet_pixel', width=width, height=height, reduced=False,
                    reductionReasons=[], requestedLongEdgePx=2400, navigationOnly=True, sourceLabel=source_label)
        return sheet, meta
    except Exception:
        sheet.close()
        raise


def execute(root, request, lease_id, owner_pid):
    if not isinstance(request, dict):
        fail('invalid_render_request', 'Expected a render request.')
    sheet = request.get('kind') == 'sheet'
    allowed = {'source', 'source_sha256', 'kind', 'page_start', 'page_end'} if sheet else {'source', 'source_sha256', 'kind', 'page', 'asset_id', 'review_element_id', 'location_map_sha256', 'mode', 'rotation', 'long_edge_px', 'crop', 'crops'}
    if set(request) - allowed or request.get('kind', 'page') not in ('page', 'sheet'):
        fail('invalid_render_request', 'Unknown render argument.')
    mode = 'current' if sheet else request.get('mode', 'auto')
    if mode not in ('auto', 'current', 'review'):
        fail('invalid_render_request', 'mode must be auto, current or review.')
    expected = request.get('source_sha256')
    if expected is not None and (not isinstance(expected, str) or not re.fullmatch('[a-f0-9]{64}', expected)):
        fail('invalid_render_request', 'source_sha256 must be a SHA-256 hex digest.')
    asset = 'asset_id' in request
    review = 'review_element_id' in request
    if review and (asset or mode != 'review' or not isinstance(request['review_element_id'], str)
            or not re.fullmatch(r'(docx|xlsx)-[a-f0-9]{64}', request['review_element_id'])
            or any(not isinstance(request.get(k), str) or not re.fullmatch('[a-f0-9]{64}', request[k]) for k in ('source_sha256', 'location_map_sha256'))):
        fail('invalid_render_request', 'Retained review requires its occurrence, review mode, source and location-map hashes.')
    if not review and 'location_map_sha256' in request:
        fail('invalid_render_request', 'location_map_sha256 requires review_element_id.')
    if asset and ('page' in request or not isinstance(request['asset_id'], str) or not re.fullmatch(r'asset-[a-f0-9]{64}', request['asset_id'])):
        fail('invalid_render_request', 'Use either page or one registered asset_id.')
    start = 1 if asset or review else integer(request.get('page_start') if sheet else request.get('page'), 1, 2_147_483_647, 'page')
    end = integer(request.get('page_end'), start, start+9, 'page_end') if sheet else start
    edge = integer(request.get('long_edge_px', 1600), 256, 3200, 'long_edge_px')
    if 'rotation' in request and (type(request['rotation']) is not int or request['rotation'] not in (0, 90, 180, 270)):
        fail('invalid_render_request', 'rotation must be 0, 90, 180 or 270.')
    if 'crop' in request and 'crops' in request:
        fail('invalid_crop', 'Use crop or crops, not both.')
    crops = request.get('crops', [request.get('crop', FULL)])
    if not isinstance(crops, list) or not 1 <= len(crops) <= 6:
        fail('invalid_crop', 'Request one to six crops.')
    crops = [checked_crop(c) for c in crops]
    source = Source(root, {**request, 'mode': mode}, start)
    if review: start = end = source.review_page
    rotation = request.get('rotation', source.rotation)
    cache = root / '.editorlm/tmp/render'
    # Reject redirected ancestors before creating anything (including inside root).
    inside(cache, root)
    for ancestor in (root / '.editorlm', root / '.editorlm/tmp', cache):
        if ancestor.is_symlink() or (hasattr(ancestor, 'is_junction') and ancestor.is_junction()):
            fail('unsafe_render_path', 'Render cache must not be redirected.')
    cache.mkdir(parents=True, exist_ok=True)
    if cache.resolve() != cache.absolute():
        fail('unsafe_render_path', 'Render cache must not be redirected.')
    lease = cache / '.leases' / f'{lease_id}.json'
    with cache_lock(cache):
        prune(cache)
        if source.pptx:
            prepare_presentation(source, cache)
        elif (source.docx or source.xlsx) and not source.asset and not source.retained_review:
            prepare_document(source, cache)
        identity = dict(version=VERSION, renderer=package_version('pypdfium2'), pillow=package_version('Pillow'), request=request, sha=source.sha, origin=source.origin,
                        rotation=rotation, inputs=[sha for _, sha in source.tracked], office=getattr(source, 'office_version', None))
        key = hashlib.sha256(json_bytes(identity)).hexdigest()
        entry_name = f'{source.sha[:12]}/{key}'
        entry = cache / entry_name
        data = None
        if (entry / 'result.json').exists():
            data = json.loads((entry / 'result.json').read_text())
            if data.get('identity') != identity:
                fail('render_cache_corrupt', 'Cached render identity does not match this request.')
            for image in data['images']:
                target = inside(root / image['imagePath'], entry)
                if digest(target) != image['imageSha256']:
                    fail('render_cache_corrupt', 'Cached image is damaged. Remove the disposable render cache and retry.')
        if data is None:
            outputs = []
            metadata = []
            count = 1 if sheet else len(crops)
            for i in range(count):
                image, meta = contact_sheet(source, start, end) if sheet else render_region(source, start, crops[i], rotation, edge)
                mime = 'image/jpeg' if sheet else 'image/png'
                content = encode(image, meta, mime, min(IMAGE_BYTES, TOTAL_BYTES//count))
                filename = f'{i+1}.jpg' if sheet else f'{i+1}.png'
                meta.update(imageId=f'{key[:12]}-{i+1}', imagePath=(entry / filename).relative_to(root).as_posix(),
                            imageSha256=hashlib.sha256(content).hexdigest())
                metadata.append(meta)
                outputs.append((filename, content))
            data = dict(images=metadata, identity=identity)
            result_bytes = json_bytes(data)
            lease_bytes = json_bytes(dict(pid=owner_pid, entries=[entry_name, *source.cache_entries]))
            prune(cache, sum(len(b) for _, b in outputs)+len(result_bytes)+len(lease_bytes), protected_extra=source.cache_entries)
            source.verify()
            entry.mkdir(parents=True, exist_ok=True)
            try:
                for name, content in outputs + [('result.json', result_bytes)]:
                    temporary = entry / (name+'.tmp')
                    temporary.write_bytes(content)
                    temporary.replace(entry / name)
            except Exception:
                shutil.rmtree(inside(entry, cache))
                raise
        source.verify()
        os.utime(entry, None)
        lease.parent.mkdir(exist_ok=True)
        lease_bytes = json_bytes(dict(pid=owner_pid, entries=[entry_name, *source.cache_entries]))
        prune(cache, len(lease_bytes), protected_extra=[entry_name, *source.cache_entries])
        lease.write_bytes(lease_bytes)
        return dict(images=[{**m, **source.metadata()} for m in data['images']])


def main():
    verify_managed_runtime()
    parser = argparse.ArgumentParser()
    parser.add_argument('--project-root', required=True)
    parser.add_argument('--request', required=True)
    parser.add_argument('--lease', required=True)
    parser.add_argument('--owner-pid', required=True, type=int)
    args = parser.parse_args()
    if not re.fullmatch('[a-f0-9-]{36}', args.lease) or args.owner_pid < 1:
        fail('invalid_render_request', 'Invalid render lease.')
    warnings.simplefilter('error')
    result = execute(Path(args.project_root).resolve(), json.loads(args.request), args.lease, args.owner_pid)
    print(json.dumps(result, ensure_ascii=True))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        code = error.code if isinstance(error, RenderError) else 'render_failed'
        message = str(error) if isinstance(error, RenderError) else 'Source viewing failed: invalid, missing or unsupported local input. Check the source and managed runtime.'
        print(json.dumps(dict(code=code, message=message)), file=sys.stderr)
        sys.exit(1)
