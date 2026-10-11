"""Shared raster/OCR primitives retain the existing caller contracts."""
import contextlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from PIL import Image
from pypdf import PdfWriter
from pypdf.generic import NameObject, ArrayObject, NumberObject
from pypdf.annotations import Rectangle
import pypdfium2 as pdfium

from pdf_targeted_review_test import fixture, reviewed_ocr_fixture
import image_ocr
import image_rendering

TOOLS = Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'


def load_tool(name):
    spec = importlib.util.spec_from_file_location(name, TOOLS / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class ImageProcessingCoreTests(unittest.TestCase):
    def test_public_render_decode_error_does_not_expose_decoder_path(self):
        viewer = load_tool('render-source-page')
        with tempfile.TemporaryDirectory() as directory:
            missing = Path(directory) / 'private-document.png'
            source = SimpleNamespace(pdf=False, path=missing, image_path=None, rotation=0)
            with self.assertRaises(viewer.RenderError) as raised:
                viewer.render_region(source, 1, dict(left=0, top=0, right=1, bottom=1), 0, 100)
            self.assertEqual(raised.exception.code, 'render_failed')
            self.assertNotIn(str(missing), str(raised.exception))
            self.assertNotIn(repr(str(missing)), str(raised.exception))
            self.assertNotIn('private-document', str(raised.exception))
            self.assertIn('Source viewing failed', str(raised.exception))

    def test_ocr_raster_matches_original_300dpi_profile_with_crop_rotation_and_annotations(self):
        ocr = load_tool('ocr-source')
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = fixture(root, b'1 0 0 rg 40 80 120 150 re f')
            writer = PdfWriter(clone_from=source)
            writer.pages[0][NameObject('/Rotate')] = NumberObject(90)
            writer.pages[0].cropbox = ArrayObject([NumberObject(v) for v in (20, 30, 280, 360)])
            writer.add_annotation(0, Rectangle(rect=(60, 100, 140, 160), interior_color='00FF00'))
            writer.write(source)
            writer.close()
            before = source.read_bytes()
            # Independent renderer call is the pre-refactor OCR profile.
            with pdfium.PdfDocument(str(source)) as document:
                with contextlib.closing(document[0]) as page:
                    with contextlib.closing(page.render(scale=300 / 72, draw_annots=True)) as bitmap:
                        expected = bitmap.to_pil().convert('RGB')
                    with contextlib.closing(page.render(scale=300 / 72, draw_annots=False)) as bitmap:
                        without_annotations = bitmap.to_pil().convert('RGB')
            with expected, without_annotations, ocr.save_pdf_page(source, 0, root / 'page.png') as actual:
                self.assertNotEqual(expected.tobytes(), without_annotations.tobytes())
                self.assertEqual(actual.size, expected.size)
                self.assertEqual(actual.tobytes(), expected.tobytes())
                with Image.open(root / 'page.png') as retained:
                    self.assertEqual(retained.tobytes(), expected.tobytes())
            self.assertEqual(source.read_bytes(), before)

    def test_image_frames_and_view_preserve_exif_and_frame_order(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'image.tiff'
            with Image.new('RGB', (12, 20), 'red') as first, Image.new('RGB', (12, 20), 'blue') as second:
                first.save(path, save_all=True, append_images=[second])
            frames = image_rendering.image_frames(path)
            try:
                self.assertEqual([frame.getpixel((0, 0)) for frame in frames], [(255, 0, 0), (0, 0, 255)])
                source = SimpleNamespace(path=path, pdf=False, image_path=None, rotation=0)
                image, meta = image_rendering.render_region(source, 2, dict(left=0, top=0, right=1, bottom=1), 0, 100)
                with image:
                    self.assertEqual(image.tobytes(), frames[1].tobytes())
                    self.assertEqual((meta['baseWidth'], meta['baseHeight']), (12, 20))
                    self.assertTrue(meta['detailLimited'])
            finally:
                for frame in frames:
                    frame.close()
            path = Path(directory) / 'exif.png'
            with Image.new('RGB', (12, 20), 'red') as image:
                exif = Image.Exif(); exif[274] = 6
                image.save(path, exif=exif)
            frames = image_rendering.image_frames(path)
            try:
                self.assertEqual(frames[0].size, (20, 12))
            finally:
                for frame in frames:
                    frame.close()

    def test_recognition_keeps_flags_words_and_boxes_without_orientation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); path = root / 'page.png'; raw = root / 'result'
            with Image.new('RGB', (20, 12), 'red') as image:
                image.save(path)
            before = path.read_bytes()
            def engine(command, tessdata, arguments, cwd):
                self.assertEqual(arguments, ['page.png', 'result', '--tessdata-dir', str(root),
                    '-l', 'heb+eng', '--oem', '1', '--psm', '3', 'txt', 'tsv'])
                raw.with_suffix('.txt').write_text('שלום world\n', encoding='utf-8')
                raw.with_suffix('.tsv').write_text('header\n5\t1\t1\t1\t1\t1\t2\t3\t8\t5\t93.5\tשלום\n', encoding='utf-8')
            with patch.object(image_ocr, 'run_tesseract', side_effect=engine) as run:
                text, words = image_ocr.ocr_image(root, path, raw, ['engine'], root, 'heb+eng')
            self.assertEqual(run.call_count, 1)
            self.assertEqual(text, 'שלום world\n')
            self.assertEqual(words, [dict(text='שלום', confidence=93.5, bbox=dict(left=2, top=3, width=8, height=5))])
            self.assertEqual(path.read_bytes(), before)

    def test_orientation_remains_explicit_in_core_and_tolerates_osd_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); path = root / 'page.png'
            for rotation in (90, 180, 270):
                with self.subTest(rotation=rotation), Image.new('RGB', (20, 12), 'red') as original:
                    original.save(path)
                    with patch.object(image_ocr, 'run_tesseract', return_value=subprocess.CompletedProcess([], 0, f'Rotate: {rotation}', '')) as run:
                        image, applied = image_ocr.orient_image(root, original, path, ['engine'], root)
                    with image:
                        self.assertEqual(applied, rotation)
                        self.assertEqual(image.size, (20, 12) if rotation == 180 else (12, 20))
                    self.assertEqual(run.call_args.args[2][-4:], ['-l', 'osd', '--psm', '0'])
            with Image.new('RGB', (20, 12)) as original, patch.object(image_ocr, 'run_tesseract', side_effect=image_ocr.ImageOcrError('OSD unavailable')):
                image, applied = image_ocr.orient_image(root, original, path, ['engine'], root)
                self.assertIs(image, original)
                self.assertEqual(applied, 0)

    def test_existing_corrected_ocr_is_reused_without_tesseract_or_second_orientation(self):
        with reviewed_ocr_fixture(rotation=90) as (root, source, relative, registry, ocr, renderer, recognizer):
            self.assertEqual(ocr.azure_ocr.orient_review_image.call_count, 1)
            previous = registry['sources'][relative]['lastProcessed']
            original_text = (root / previous['parsedTextPath']).read_bytes()
            old = json.loads((root / previous['ocrManifestPath']).read_text())
            self.assertIn(9, ocr.REUSABLE_OCR_PROCESSOR_VERSIONS)
            self.assertEqual(old['processorVersion'], ocr.PROCESSOR_VERSION)
            with patch.object(ocr, '_invoke_tesseract', side_effect=AssertionError('Valid OCR must be reused')):
                ocr.process_ocr(root, relative, source, registry)
            current = registry['sources'][relative]['lastProcessed']
            new = json.loads((root / current['ocrManifestPath']).read_text())
            self.assertEqual((root / current['parsedTextPath']).read_bytes(), original_text)
            for key in ('ocrRuntimeSignature', 'engineVersion', 'languages', 'languageData', 'dpi'):
                self.assertEqual(new[key], old[key])
            self.assertEqual(new['pages'][0]['rotationApplied'], 90)
            for key in ('imagePath', 'rawTextPath', 'rawAzurePath', 'rawLayoutPath', 'artifactHashes'):
                self.assertEqual(new['pages'][0][key], old['pages'][0][key])
            self.assertEqual(recognizer.call_count, 1)
            self.assertEqual(renderer.call_count, 1)
            self.assertEqual(ocr.azure_ocr.orient_review_image.call_count, 1)

    def test_new_pdf_pages_and_image_frames_keep_automatic_orientation(self):
        with reviewed_ocr_fixture(publish_review=False, page_count=3, rotation=180) as (root, _, relative, registry, ocr, renderer, recognizer):
            self.assertEqual(renderer.call_count, 3)
            self.assertEqual(ocr.azure_ocr.orient_review_image.call_count, 3)
            self.assertEqual(recognizer.call_count, 3)
            manifest = json.loads((root / registry['sources'][relative]['lastProcessed']['ocrManifestPath']).read_text())
            self.assertEqual([page['rotationApplied'] for page in manifest['pages']], [180, 180, 180])
            relative = 'sources/frames.tiff'; source = root / relative
            frames = [Image.new('RGB', (12, 20), color) for color in ('red', 'blue', 'green')]
            try:
                frames[0].save(source, save_all=True, append_images=frames[1:])
            finally:
                for frame in frames:
                    frame.close()
            from source_state import create_source_lifecycle
            sha = ocr.file_fingerprint(source)
            registry['sources'][relative] = dict(create_source_lifecycle(sha), sourceSha256=sha, format='image')
            (root / '.editorlm/state/source-registry.json').write_text(json.dumps(registry), encoding='utf-8')
            ocr.azure_ocr.orient_review_image.reset_mock(); recognizer.reset_mock(); renderer.reset_mock()
            recognize = recognizer.side_effect
            def check_order(*args):
                self.assertEqual(ocr.azure_ocr.orient_review_image.call_count, recognizer.call_count)
                return recognize(*args)
            recognizer.side_effect = check_order
            ocr.process_ocr(root, relative, source, registry)
            self.assertEqual(ocr.azure_ocr.orient_review_image.call_count, 3)
            self.assertEqual(recognizer.call_count, 3)
            self.assertEqual(renderer.call_count, 0)
            manifest = json.loads((root / registry['sources'][relative]['lastProcessed']['ocrManifestPath']).read_text())
            self.assertEqual([page['rotationApplied'] for page in manifest['pages']], [180, 180, 180])

    def test_core_errors_are_translated_to_existing_tool_contracts(self):
        ocr, viewer = load_tool('ocr-source'), load_tool('render-source-page')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'bad.pdf'; path.write_bytes(b'invalid')
            with self.assertRaises(image_rendering.ImageRenderError) as error:
                image_rendering.render_pdf_page(path, 0, 300)
            self.assertEqual(error.exception.code, 'decode_failed')
            with self.assertRaises(RuntimeError) as error:
                ocr.save_pdf_page(path, 0, path.with_suffix('.png'))
            self.assertIs(type(error.exception), RuntimeError)
            source = SimpleNamespace(path=path, pdf=True)
            with self.assertRaises(viewer.RenderError) as error:
                viewer.render_region(source, 1, dict(left=0, top=0, right=1, bottom=1), 0, 100)
            self.assertEqual(error.exception.code, 'render_failed')
            path = fixture(directory, b'')
            source.path = path
            with patch.object(viewer, 'BITMAP_PIXELS', 1), self.assertRaises(viewer.RenderError) as error:
                viewer.render_region(source, 1, dict(left=0, top=0, right=1, bottom=1), 0, 100)
            self.assertEqual(error.exception.code, 'render_bitmap_limit')
            with patch.object(image_ocr, 'run_tesseract', side_effect=image_ocr.ImageOcrError('engine failed')):
                with self.assertRaises(RuntimeError) as error:
                    ocr.ocr_image(Path(directory), path, path.with_suffix('.raw'), ['engine'], Path(directory))
            self.assertIs(type(error.exception), RuntimeError)


if __name__ == '__main__':
    unittest.main()
