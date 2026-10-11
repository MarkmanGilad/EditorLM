"""Shared local raster primitives; callers own source identity and storage policy."""
import contextlib
import math
from functools import wraps

class ImageRenderError(Exception):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)

def fail(code, message):
    raise ImageRenderError(code, message)

def _render_errors(operation):
    """Keep decoding errors independent of the public viewing/OCR contracts."""
    @wraps(operation)
    def call(*args, **kwargs):
        try:
            return operation(*args, **kwargs)
        except ImageRenderError:
            raise
        except Exception as error:
            raise ImageRenderError('decode_failed', str(error)) from error
    return call


def _image_frame(frame):
    from PIL import ImageOps
    return ImageOps.exif_transpose(frame.copy()).convert('RGB')


@_render_errors
def image_frames(path):
    from PIL import Image, ImageSequence
    frames = []
    try:
        with Image.open(path) as image:
            for frame in ImageSequence.Iterator(image):
                frames.append(_image_frame(frame))
        return frames
    except Exception:
        for frame in frames:
            frame.close()
        raise


def _pdf_bitmap(page, scale, **options):
    with contextlib.closing(page.render(scale=scale, draw_annots=True, **options)) as bitmap:
        return bitmap.to_pil().convert('RGB')

@_render_errors
def render_pdf_page(path, page_index, dpi):
    try:
        import pypdfium2 as pdfium
    except ImportError as error:
        raise ImageRenderError('renderer_missing', "EditorLM's private runtime is missing the pinned PDF renderer.") from error
    with pdfium.PdfDocument(str(path)) as document:
        if not 0 <= page_index < len(document):
            fail('invalid_page', 'Page is outside this PDF.')
        with contextlib.closing(document[page_index]) as page:
            return _pdf_bitmap(page, dpi / 72)

@_render_errors
def render_region(source, page_number, crop, rotation, edge, pixel_limit=20_000_000):
    from PIL import Image, ImageSequence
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
                if (x1 - x0) * (y1 - y0) > pixel_limit:
                    fail('bitmap_limit', 'Crop exceeds the working bitmap limit. Request a smaller output.')
                # render() ceils each crop margin * scale. A quarter-pixel
                # inward bias prevents floating point overshoot at integers.
                margins = tuple(max(0, n - 0.25) / scale for n in (x0, full_h-y1, full_w-x1, y0))
                image = _pdf_bitmap(page, scale, rotation=rotation, crop=margins)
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
                    image = _image_frame(frame)
                    break
            if image is None:
                fail('invalid_page', 'Frame is outside this image.')
        recipe = getattr(source, 'review_recipe', None)
        if recipe and (image.width != recipe['canvas']['width'] or image.height != recipe['canvas']['height']):
            image.close()
            fail('invalid_ocr_state', 'Deferred frame canvas does not match its source.')
        # Stored snapshots already contain the base rotation; deferred frames do not.
        oriented = image.rotate(-(rotation-(source.rotation if source.image_path else 0)), expand=True)
        image.close()
        image = oriented
        base_w, base_h = full_w, full_h = image.size
        x0, y0 = math.floor(crop['left']*full_w), math.floor(crop['top']*full_h)
        x1, y1 = math.ceil(crop['right']*full_w), math.ceil(crop['bottom']*full_h)
        crop_w, crop_h = x1-x0, y1-y0
        scale = min(1, edge / max(crop_w, crop_h))
        output_size = (max(1, round(crop_w*scale)), max(1, round(crop_h*scale)))
        if output_size[0] * output_size[1] > pixel_limit:
            image.close()
            fail('bitmap_limit', 'Crop output exceeds the working bitmap limit. Request a smaller output.')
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
    return image, meta

