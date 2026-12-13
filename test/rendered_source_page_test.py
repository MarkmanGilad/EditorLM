"""Real local renderer tests with synthetic registered sources only."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import subprocess
import tempfile
import unittest
import uuid
from unittest.mock import patch

from PIL import Image, ImageDraw
from pypdf import PdfReader, PdfWriter

TOOLS = Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'
sys.path.insert(0, str(TOOLS))
from source_state import create_source_lifecycle, empty_source_registry, source_content_binding
from project_layout import ensure_managed_directory, local_io_root, publish_immutable
spec = importlib.util.spec_from_file_location('renderer', TOOLS / 'render-source-page.py')
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


class RenderTests(unittest.TestCase):
    def retained_fixture(self, extension, embedded):
        import runpy
        if extension == 'docx':
            from docx_source_probe import build_fixture
        else:
            from xlsx_source_probe import build_fixture
        source = self.register('retained.' + extension, build_fixture(self.root).read_bytes())
        metadata, files = {}, {}
        extract = runpy.run_path(str(TOOLS / 'extract-source.py'))['extract_' + extension]
        text, entries = extract(self.root / source, metadata, files)
        directory = self.root / ('.editorlm/processed/retained-' + extension)
        directory.mkdir(parents=True, exist_ok=True)
        for name, data in files.items():
            target = directory / name; target.parent.mkdir(exist_ok=True); target.write_bytes(data)
        canonical = directory / 'text.txt'; canonical.write_text(text, encoding='utf-8')
        asset = next(a for a in metadata['visualAssets'] if not a.get('renderOnly'))
        item = asset['occurrences'][0]; sha = self.records[source]['sourceSha256']
        mapping = dict(status='verified', method='embedded_image' if embedded else 'agent_visual', sourceSha256=sha,
                       elementId=item['elementId'], contextSha256=item['contextSha256'], basis='Synthetic retained occurrence evidence')
        relative = lambda file: file.relative_to(self.root).as_posix()
        if embedded:
            evidence = directory / asset['path']
            mapping.update(assetId=asset['id'], assetSha256=asset['sha256'], assetPath=relative(evidence), contextBasis=item['sourceLocation'])
        else:
            derivative_id = 'c' * 64
            evidence = directory / ('review-derivative-' + derivative_id + '.pdf')
            first, second = Image.new('RGB', (120, 120), 'red'), Image.new('RGB', (120, 120), 'blue')
            first.save(evidence, 'PDF', save_all=True, append_images=[second]); first.close(); second.close()
            manifest = evidence.with_suffix('.json')
            manifest.write_text(json.dumps(dict(identity=dict(kind='writer-pdf' if extension == 'docx' else 'calc-pdf', sourceSha256=sha),
                sourceSha256=sha, derivativeId=derivative_id, pdfSha256=r.digest(evidence), pages=[dict(page=1), dict(page=2)],
                rendererEnvironment={'unavailableNow': True})))
            mapping.update(derivativeId=derivative_id, derivativeSha256=r.digest(evidence), derivativePath=relative(evidence),
                manifestPath=relative(manifest), manifestSha256=r.digest(manifest), pageStart=1, pageEnd=2)
        item['review'] = dict(status='not_material', note='Controlled mapping contract; no layout verification claim', mapping=mapping)
        metadata.update(format='docx' if extension == 'docx' else 'excel', sourcePath=source, entries=entries,
                        canonicalTextSha256=r.digest(canonical))
        location = directory / 'map.json'; location.write_text(json.dumps(metadata), encoding='utf-8')
        self.records[source]['lastProcessed'] = dict(sourceSha256=sha, canonicalTextSha256=r.digest(canonical),
            parsedTextPath=relative(canonical), locationMapPath=relative(location), locationMapSha256=r.digest(location))
        self.save()
        request = dict(source=source, mode='review', source_sha256=sha, location_map_sha256=r.digest(location), review_element_id=item['elementId'])
        return request, evidence, item

    def test_retained_office_evidence_views_without_office_and_survives_cache_cleanup(self):
        import shutil
        for extension in ('docx', 'xlsx'):
            for embedded in (True, False):
                with self.subTest(extension=extension, embedded=embedded):
                    request, evidence, item = self.retained_fixture(extension, embedded)
                    original = evidence.read_bytes(); registry = self.registry.read_bytes()
                    if not embedded:
                        with self.assertRaisesRegex(r.RenderError, 'Select one derivative page'):
                            r.execute(self.root, request, uuid.uuid4().hex, os.getpid())
                        request['page'] = 2
                    with patch.object(r, 'prepare_document', side_effect=AssertionError('Retained evidence must not invoke Office')):
                        for _ in range(2):
                            result = r.execute(self.root, request, uuid.uuid4().hex, os.getpid())['images'][0]
                            self.assertTrue(result['retainedEvidence'])
                            self.assertEqual(result['reviewElementId'], item['elementId'])
                            self.assertEqual(result['sourceLocation'], item['sourceLocation'])
                            self.assertEqual(result['mappingStatus'], 'verified')
                            if embedded:
                                self.assertIsNone(result['page'])
                            else:
                                self.assertEqual(result['derivativePage'], 2)
                                with self.pixels(result) as image:
                                    self.assertGreater(image.getpixel((image.width // 2, image.height // 2))[2], 240)
                            cache = (self.root / '.editorlm/tmp/render').resolve()
                            cache.relative_to(self.root.resolve())
                            shutil.rmtree(cache)
                    self.assertEqual(evidence.read_bytes(), original)
                    self.assertEqual(self.registry.read_bytes(), registry)
                    for invalid in ({'source_sha256': '0' * 64}, {'location_map_sha256': '0' * 64},
                                    {'review_element_id': extension + '-' + '0' * 64}, {'mode': 'current'},
                                    {'asset_id': 'asset-' + '0' * 64}, {'page': 3},
                                    {'derivative_path': str(evidence)}):
                        with self.assertRaises(r.RenderError):
                            r.execute(self.root, {**request, **invalid}, uuid.uuid4().hex, os.getpid())
                    source_path = self.root / request['source']; original_source = source_path.read_bytes()
                    source_path.write_bytes(original_source + b'changed source')
                    with self.assertRaisesRegex(r.RenderError, 'unchanged registered Office source'):
                        r.execute(self.root, request, uuid.uuid4().hex, os.getpid())
                    source_path.write_bytes(original_source)
                    evidence.write_bytes(b'damaged retained evidence')
                    with self.assertRaisesRegex(r.RenderError, 'recorded visual evidence is damaged'):
                        r.execute(self.root, request, uuid.uuid4().hex, os.getpid())
                    evidence.unlink()
                    with self.assertRaisesRegex(r.RenderError, 'Recorded review evidence is missing'):
                        r.execute(self.root, request, uuid.uuid4().hex, os.getpid())

    def test_calc_page_view_is_a_derivative_with_cache_and_navigation_only_sheet(self):
        import office_renderer
        from xlsx_source_probe import build_fixture
        source = self.register('calc.xlsx', build_fixture(self.root).read_bytes())
        original = (self.root/source).read_bytes()
        fonts = {'files': [], 'unavailableRoots': []}
        calls = []
        class StubCalc:
            OPTIONS = {'SinglePageSheets': {'type': 'boolean', 'value': 'true'}}
            version = 'fixture'
            def __init__(self, directory, fail): pass
            def environment(self): return {'sha256': 'fixture'}
            def render(self, original, directory):
                calls.append(original)
                pdf = directory/'calc.pdf'
                writer = PdfWriter(); writer.add_blank_page(600, 400); writer.add_blank_page(300, 100); writer.write(pdf)
                return dict(path=str(pdf), derivativeId='c'*64, sourceSha256=r.digest(original), pdfSha256=r.digest(pdf),
                    fontEnvironment=fonts, rendererEnvironment=self.environment(), pages=[{'page': 1}, {'page': 2}])
        with patch.object(office_renderer, 'SpreadsheetRenderer', StubCalc), patch.object(office_renderer, 'document_font_environment', return_value=fonts):
            first = self.call(source)[0]
            self.assertEqual(first['origin'], 'calc_derivative')
            self.assertEqual(first['unitKind'], 'calc-page')
            self.assertEqual(first['mappingStatus'], 'unresolved')
            self.assertIn('stored results', first['locationBasis'])
            second = self.call(source, page=2)[0]
            self.assertEqual(second['derivative'], first['derivative']); self.assertEqual(len(calls), 1)
            sheet = r.execute(self.root, dict(source=source, kind='sheet', page_start=1, page_end=2), uuid.uuid4().hex, os.getpid())['images'][0]
            self.assertTrue(sheet['navigationOnly']); self.assertIn('calc pages', sheet['sourceLabel'])
            self.assertEqual(sheet['derivative'], first['derivative'])
            with self.assertRaises(r.RenderError): self.call(source, mode='review')
            (self.root/first['derivative']['path']).write_bytes(b'changed')
            with self.assertRaisesRegex(r.RenderError, 'derivative changed'): self.call(source)
        self.assertEqual((self.root/source).read_bytes(), original)

    def test_xlsx_shared_image_view_preserves_occurrences_and_rejects_chart_xml(self):
        import runpy
        from xlsx_source_probe import build_fixture
        source = self.register('visual.xlsx', build_fixture(self.root).read_bytes())
        original = (self.root/source).read_bytes()
        extract = runpy.run_path(str(TOOLS / 'extract-source.py'))['extract_xlsx']
        metadata, files = {}, {}
        text, entries = extract(self.root/source, metadata, files)
        directory = self.root / '.editorlm/processed/xlsx'; directory.mkdir(parents=True)
        for name, data in files.items():
            target = directory/name; target.parent.mkdir(exist_ok=True); target.write_bytes(data)
        metadata.update(format='excel', sourcePath=source, entries=entries)
        location = directory/'map.json'; location.write_text(json.dumps(metadata), encoding='utf-8')
        self.records[source]['lastProcessed'] = dict(sourceSha256=self.records[source]['sourceSha256'],
            locationMapPath=location.relative_to(self.root).as_posix(), locationMapSha256=r.digest(location))
        self.save()
        shared = next(a for a in metadata['visualAssets'] if not a.get('renderOnly'))
        request = dict(source=source, asset_id=shared['id'], source_sha256=self.records[source]['sourceSha256'])
        result = r.execute(self.root, request, uuid.uuid4().hex, os.getpid())['images'][0]
        self.assertEqual(result['occurrenceCount'], 3)
        self.assertEqual({o['sourceLocation'] for o in result['occurrences']},
                         {'Evidence!A6', 'Evidence!D6', 'Hidden evidence!C3'})
        self.assertEqual(result['mappingStatus'], 'unresolved')
        self.assertEqual(result['visualFidelity'], 'embedded_image_only')
        self.assertIsNone(result['page'])
        self.assertEqual((result['baseWidth'], result['baseHeight']), (200, 60))
        chart = next(a for a in metadata['visualAssets'] if a.get('renderOnly'))
        with self.assertRaisesRegex(r.RenderError, 'verified chart/object'):
            r.execute(self.root, {**request, 'asset_id': chart['id']}, uuid.uuid4().hex, os.getpid())
        self.assertEqual((self.root/source).read_bytes(), original)
        (directory/shared['path']).write_bytes(b'changed')
        with self.assertRaisesRegex(r.RenderError, 'bytes changed'):
            r.execute(self.root, request, uuid.uuid4().hex, os.getpid())

    def test_docx_embedded_asset_view_does_not_render_writer(self):
        import runpy
        import office_renderer
        from docx_source_probe import build_fixture
        source = self.register('asset.docx', build_fixture(self.root).read_bytes())
        extract = runpy.run_path(str(TOOLS / 'extract-source.py'))['extract_docx']
        metadata, files = {}, {}
        text, entries = extract(self.root/source, metadata, files)
        directory = self.root / '.editorlm/processed/docx'; directory.mkdir(parents=True)
        for name, data in files.items():
            target = directory/name; target.parent.mkdir(exist_ok=True); target.write_bytes(data)
        (directory/'text.txt').write_text(text, encoding='utf-8')
        metadata.update(format='docx', sourcePath=source, entries=entries, canonicalTextSha256=r.digest(directory/'text.txt'))
        location = directory/'map.json'; location.write_text(json.dumps(metadata), encoding='utf-8')
        self.records[source]['lastProcessed'] = dict(sourceSha256=self.records[source]['sourceSha256'],
            canonicalTextSha256=metadata['canonicalTextSha256'], locationMapPath=location.relative_to(self.root).as_posix(), locationMapSha256=r.digest(location))
        self.save()
        shared = next(a for a in metadata['visualAssets'] if len(a['occurrences']) == 2)
        with patch.object(office_renderer, 'DocumentRenderer', side_effect=AssertionError('Raw asset viewing must not call Writer')):
            result = r.execute(self.root, dict(source=source, asset_id=shared['id'], source_sha256=self.records[source]['sourceSha256']), str(uuid.uuid4()), os.getpid())['images'][0]
        self.assertEqual(result['origin'], 'visual_asset'); self.assertEqual(result['unitKind'], 'docx-element')
        self.assertEqual(result['occurrenceCount'], 2); self.assertIsNone(result['page'])
        self.assertNotIn('derivative', result); self.assertNotIn('derivativePage', result)
        self.assertEqual((result['baseWidth'], result['baseHeight']), (360, 100))

    def test_docx_writer_view_cache_and_derivative_metadata(self):
        import office_renderer
        from docx_source_probe import build_fixture
        source = self.register('writer.docx', build_fixture(self.root).read_bytes())
        fonts = {'files': [], 'platform': 'fixture', 'unavailableRoots': []}
        environments = [{'sha256': 'initial'}]
        calls = []
        class StubWriter:
            OPTIONS = {}
            version = 'fixture'
            def __init__(self, directory, fail): pass
            def environment(self): return dict(environments[0])
            def render(self, original, directory):
                calls.append(original)
                pdf = directory / 'writer.pdf'
                writer = PdfWriter(); writer.add_blank_page(612, 792); writer.add_blank_page(792, 612); writer.write(pdf)
                return dict(path=str(pdf), derivativeId='d'*64, sourceSha256=r.digest(original), pdfSha256=r.digest(pdf),
                            fontEnvironment=fonts, rendererEnvironment=self.environment(), pages=[{'page': 1}, {'page': 2}], mappingStatus='unresolved', visualVerified=False)
        with patch.object(office_renderer, 'DocumentRenderer', StubWriter), patch.object(office_renderer, 'document_font_environment', return_value=fonts) as font_probe:
            def view(request): return r.execute(self.root, {'source': source, **request}, uuid.uuid4().hex, os.getpid())
            first = view({'page': 1})['images'][0]
            second = view({'page': 2})['images'][0]
            self.assertEqual(first['origin'], 'writer_derivative')
            self.assertEqual(first['unitKind'], 'writer-page')
            self.assertEqual(first['mappingStatus'], 'unresolved')
            self.assertEqual(first['derivative'], second['derivative'])
            self.assertEqual(len(calls), 1)
            sheet = view({'kind': 'sheet', 'page_start': 1, 'page_end': 2})['images'][0]
            self.assertTrue(sheet['navigationOnly']); self.assertIn('writer pages', sheet['sourceLabel'])
            self.assertEqual(sheet['derivative']['sha256'], first['derivative']['sha256'])
            environments[0] = {'sha256': 'changed library, same version'}
            refreshed = view({'page': 1})['images'][0]
            self.assertNotEqual(refreshed['derivative']['path'], first['derivative']['path'])
            self.assertEqual(len(calls), 2)
            environments[0] = {'sha256': 'initial'}
            original_fonts = fonts
            fonts = {**fonts, 'files': [{'path': 'fixture-font', 'sha256': 'changed'}]}
            font_probe.return_value = fonts
            changed_font = view({'page': 1})['images'][0]
            self.assertNotEqual(changed_font['derivative']['path'], first['derivative']['path'])
            self.assertEqual(len(calls), 3)
            fonts = original_fonts; font_probe.return_value = fonts
            with self.assertRaises(r.RenderError): view({'page': 1, 'mode': 'review'})
            (self.root / first['derivative']['path']).write_bytes(b'corrupt')
            with self.assertRaises(r.RenderError): view({'page': 1})

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='editorlm-render-test-')
        self.root = Path(self.temp.name).resolve()
        (self.root / 'sources').mkdir()
        (self.root / '.editorlm/state').mkdir(parents=True)
        (self.root / '.editorlm/state/project-settings.json').write_text('{"layoutVersion":2}')
        self.registry = self.root / '.editorlm/state/source-registry.json'
        self.records = {}
        self.leases = []

    def tearDown(self):
        self.temp.cleanup()

    def register(self, name, content):
        source = 'sources/'+name
        path = self.root/source
        path.write_bytes(content)
        self.records[source] = dict(**create_source_lifecycle(r.digest(path)), sourceSha256=r.digest(path))
        self.save()
        return source

    def save(self):
        self.registry.write_text(json.dumps(dict(empty_source_registry(), sources=self.records)))

    def png(self, name='image.png', size=(600, 400)):
        image = Image.new('RGB', size, 'white')
        draw = ImageDraw.Draw(image)
        w, h = size
        draw.rectangle((0, 0, w//2-1, h//2-1), fill='red')
        draw.rectangle((w//2, 0, w-1, h//2-1), fill='green')
        draw.rectangle((0, h//2, w//2-1, h-1), fill='blue')
        out = io.BytesIO()
        image.save(out, format='PNG')
        image.close()
        return self.register(name, out.getvalue())

    def pdf(self, pages=1, rotate=0):
        image = Image.new('RGB', (600, 600), 'white')
        draw = ImageDraw.Draw(image)
        draw.rectangle((0, 0, 299, 299), fill='red')
        draw.rectangle((300, 0, 599, 299), fill='green')
        draw.rectangle((0, 300, 299, 599), fill='blue')
        out = io.BytesIO()
        image.save(out, format='PDF', resolution=72)
        image.close()
        reader = PdfReader(out)
        writer = PdfWriter()
        for _ in range(pages):
            page = writer.add_page(reader.pages[0])
            if rotate:
                page.rotate(rotate)
        result = io.BytesIO()
        writer.write(result)
        return self.register('document.pdf', result.getvalue())

    def snapshot(self, source, image_source=None, rotation=0, page=1):
        directory = self.root / '.editorlm/processed/test/ocr'
        directory.mkdir(parents=True, exist_ok=True)
        image_path = '.editorlm/processed/test/ocr/page.png'
        with Image.open(self.root / (image_source or source)) as image:
            image.rotate(-rotation, expand=True).save(self.root/image_path)
        pointer = '.editorlm/processed/test/ocr/manifest.json'
        manifest = dict(sourceBinding=source_content_binding(self.records[source]), sourcePath=source, sourceFingerprint=self.records[source]['sourceSha256'],
                        pages=[dict(page=page, imagePath=image_path, rotationApplied=rotation)])
        (self.root/pointer).write_text(json.dumps(manifest))
        self.records[source]['lastProcessed'] = dict(ocrManifestPath=pointer)
        self.save()
        return self.root/pointer

    def call(self, source, **options):
        lease = str(uuid.uuid4())
        self.leases.append(lease)
        return r.execute(self.root, {'source': source, 'page': 1, **options}, lease, os.getpid())['images']

    def sheet(self, source, start, end):
        lease = str(uuid.uuid4())
        self.leases.append(lease)
        return r.execute(self.root, dict(kind='sheet', source=source, page_start=start, page_end=end), lease, os.getpid())['images'][0]

    def pixels(self, result):
        with Image.open(self.root/result['imagePath']) as image:
            return image.copy()

    def deferred(self, source, rotation=0, page=1):
        from ocr_review_evidence import page_canvases
        from image_rendering import image_frames
        binding = source_content_binding(self.records[source])
        frames = None if source.endswith('.pdf') else image_frames(self.root/source)
        try:
            canvas = page_canvases(self.root/source, [page], frames)[page]
        finally:
            for frame in frames or []: frame.close()
        recipe = dict(kind='source-page', version=1, sourceBinding=binding, page=page,
                      rotationApplied=rotation, canvas=canvas)
        pointer = '.editorlm/processed/test/ocr/manifest.json'
        manifest = dict(sourceBinding=binding, sourcePath=source, sourceFingerprint=binding['sourceSha256'],
            pages=[dict(page=page, mode='ocr', rotationApplied=rotation, reviewImage=recipe)])
        target = self.root/pointer; target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(manifest))
        self.records[source]['lastProcessed'] = dict(ocrManifestPath=pointer); self.save()
        return target

    def test_deferred_pdf_rotation_crop_and_cache_leave_review_immutable(self):
        for intrinsic in (0,90,180,270):
            source = self.pdf(rotate=intrinsic)
            for rotation in (0,90,180,270):
                manifest = self.deferred(source, rotation)
                before = manifest.read_bytes()
                crop = dict(left=0, top=0, right=.5, bottom=.5)
                expected = self.call(source, mode='current', rotation=rotation, crop=crop)[0]
                actual = self.call(source, mode='review', crop=crop)[0]
                self.assertEqual(actual['origin'], 'ocr_source_page')
                self.assertEqual(actual['rotation'], rotation)
                with self.pixels(expected) as a, self.pixels(actual) as b:
                    self.assertEqual(a.tobytes(), b.tobytes())
                with patch.object(r, 'render_region', side_effect=AssertionError('Cached view must not draw')):
                    again = self.call(source, mode='review', crop=crop)[0]
                self.assertEqual(actual['imagePath'], again['imagePath'])
                self.assertEqual(manifest.read_bytes(), before)

    def test_deferred_frame_rotates_once_and_selects_tiff_frame(self):
        source = self.png()
        second = Image.new('RGB',(600,400),'yellow')
        with Image.open(self.root/source) as first:
            output=io.BytesIO();first.save(output,format='TIFF',save_all=True,append_images=[second])
        second.close()
        source=self.register('frames.tiff',output.getvalue())
        for page in (1,2):
            for rotation in (0,90,180,270):
                self.deferred(source,rotation,page)
                expected=self.call(source,mode='current',page=page,rotation=rotation)[0]
                actual=self.call(source,mode='review',page=page)[0]
                with self.pixels(expected) as a,self.pixels(actual) as b:
                    self.assertEqual(a.size,b.size);self.assertEqual(a.tobytes(),b.tobytes())

    def test_deferred_rejects_changed_missing_and_invalid_evidence(self):
        source=self.png();manifest=self.deferred(source)
        original=(self.root/source).read_bytes();state=json.loads(manifest.read_text())
        for alter in ('binding','page','rotation','canvas','kind','both'):
            invalid=json.loads(json.dumps(state));entry=invalid['pages'][0];recipe=entry['reviewImage']
            if alter=='binding':recipe['sourceBinding']['versionId']='v999'
            if alter=='page':recipe['page']=2
            if alter=='rotation':recipe['rotationApplied']=45
            if alter=='canvas':recipe['canvas']['width']=-1
            if alter=='kind':recipe['kind']='current'
            if alter=='both':entry['imagePath']='.editorlm/processed/nonexistent.png'
            manifest.write_text(json.dumps(invalid))
            with self.assertRaises(r.RenderError):self.call(source,mode='review')
        manifest.write_text(json.dumps(state))
        (self.root/source).write_bytes(b'changed')
        with self.assertRaisesRegex(r.RenderError,'unchanged'):self.call(source,mode='review')
        (self.root/source).unlink()
        with self.assertRaisesRegex(r.RenderError,'unchanged'):self.call(source,mode='review')
        (self.root/source).write_bytes(original)
        render=r.render_region
        def mutate(*args):
            result=render(*args);(self.root/source).write_bytes(b'changed while rendering');return result
        with patch.object(r,'render_region',side_effect=mutate),self.assertRaisesRegex(r.RenderError,'changed during'):
            self.call(source,mode='review')

    def test_current_without_ocr_and_no_state_changes(self):
        source = self.pdf()
        before = {p: p.read_bytes() for p in self.root.rglob('*') if p.is_file()}
        result = self.call(source, mode='current')[0]
        self.assertEqual(result['origin'], 'current_source')
        self.assertEqual(result['sourceSha256'], self.records[source]['sourceSha256'])
        self.assertEqual(result['representedMatchesRegistered'], 'match')
        for path, content in before.items():
            self.assertEqual(path.read_bytes(), content)
        self.assertFalse((self.root/'.editorlm/processed').exists())

    def test_navigation_sheet_does_not_change_review_or_processing_state(self):
        source = self.pdf()
        review = self.root/'.editorlm/processed/fixture/ocr'
        review.mkdir(parents=True)
        (review/'review-queue.json').write_text('{"items":[{"id":"page-0001"}]}')
        (review/'corrections.jsonl').write_text('')
        def snapshot():
            return {p.relative_to(self.root): p.read_bytes() for p in self.root.rglob('*')
                    if p.is_file() and not p.is_relative_to(self.root/'.editorlm/tmp')}
        before = snapshot()
        result = self.sheet(source, 1, 1)
        self.assertTrue(result['navigationOnly'])
        self.assertEqual(snapshot(), before)

    def test_notebook_asset_is_version_bound_read_only_and_not_a_page(self):
        from visual_source_contract import VisualAssets
        source = self.register('lesson.ipynb', b'{"nbformat":4,"cells":[]}')
        png = self.png()
        assets = VisualAssets()
        assets.add((self.root/png).read_bytes(), 'image/png', dict(unitKind='cell', unitIndex=2,
                   elementId='cell[2]/output[1]', sourceLocation='cell[2]/output[1]', outputIndex=1))
        directory = self.root/'.editorlm/processed/notebook'
        directory.mkdir(parents=True)
        for name, data in assets.files.items():
            (directory/name).parent.mkdir(exist_ok=True)
            (directory/name).write_bytes(data)
        sha = self.records[source]['sourceSha256']
        location = dict(schemaVersion=5, format='notebook', cellCount=2, entries=[],
                        sourcePath=source, sourceSha256=sha, visualAssets=list(assets.records.values()))
        map_path = directory/'location-map.json'
        map_path.write_text(json.dumps(location))
        self.records[source]['lastProcessed'] = dict(sourceSha256=sha, locationMapSha256=r.digest(map_path),
                        locationMapPath=map_path.relative_to(self.root).as_posix())
        self.save()
        asset = location['visualAssets'][0]
        request = dict(source=source, source_sha256=sha, asset_id=asset['id'], mode='review')
        before = {p: p.read_bytes() for p in self.root.rglob('*') if p.is_file()}
        result = r.execute(self.root, request, str(uuid.uuid4()), os.getpid())['images'][0]
        self.assertEqual((result['origin'], result['unitKind'], result['page']), ('visual_asset', 'cell', None))
        self.assertEqual(result['assetSha256'], asset['sha256'])
        for p, data in before.items():
            self.assertEqual(p.read_bytes(), data)
        for changes, code in ((dict(page=1), 'invalid_render_request'),
                              (dict(asset_id='asset-'+'0'*64), 'visual_asset_not_found'),
                              (dict(source_sha256='0'*64), 'source_version_mismatch')):
            with self.assertRaises(r.RenderError) as caught:
                r.execute(self.root, {**request, **changes}, str(uuid.uuid4()), os.getpid())
            self.assertEqual(caught.exception.code, code)
        (directory/asset['path']).write_bytes(b'changed')
        with self.assertRaises(r.RenderError) as caught:
            r.execute(self.root, request, str(uuid.uuid4()), os.getpid())
        self.assertEqual(caught.exception.code, 'invalid_visual_state')

    def test_impress_hidden_slide_once_without_notes_and_reuses_derivative(self):
        from office_renderer import find_soffice, PresentationRenderer
        if not find_soffice():
            self.skipTest('Installed LibreOffice is required for the Impress acceptance fixture.')
        from pptx import Presentation
        from pptx.dml.color import RGBColor
        from pptx.util import Inches
        deck = Presentation()
        for n, color in enumerate(((255, 0, 0), (0, 255, 0), (0, 0, 255)), 1):
            slide = deck.slides.add_slide(deck.slide_layouts[6])
            slide.background.fill.solid()
            slide.background.fill.fore_color.rgb = RGBColor(*color)
            slide.shapes.add_textbox(Inches(1), Inches(1), Inches(6), Inches(1)).text = f'Slide {n} — שלום'
            slide.notes_slide.notes_text_frame.text = f'NOTES MUST NOT BE A PAGE {n}'
            if n == 2:
                slide._element.set('show', '0')
        data = io.BytesIO()
        deck.save(data)
        source = self.register('slides.pptx', data.getvalue())
        original = (self.root/source).read_bytes()
        real_render = PresentationRenderer.render
        installed_version = subprocess.check_output([str(find_soffice()), '--version'], text=True).split()[1]
        calls = []
        def render(renderer, *args):
            calls.append(1)
            return real_render(renderer, *args)
        with patch.object(PresentationRenderer, 'render', render):
            for n in (1, 2, 3):
                result = self.call(source, page=n)[0]
                self.assertEqual((result['unitKind'], result['unitIndex']), ('slide', n))
                self.assertEqual(result['officeRendererVersion'], installed_version)
                self.assertEqual(result['renderer'], 'impress')
                self.assertEqual(result['visualFidelity'], 'limited')
                with self.pixels(result) as image:
                    pixel = image.getpixel((image.width-20, image.height-20))
                    self.assertGreater(pixel[n-1], 240)
            self.assertEqual(len(calls), 1)
            with patch('office_renderer.theme_font_policy', return_value={'version': 99, 'fonts': {}}):
                self.call(source, page=1)
            self.assertEqual(len(calls), 2)
        self.assertEqual((self.root/source).read_bytes(), original)
        pdf = next((self.root/'.editorlm/tmp/render').glob('*/*/slides.pdf'))
        pages = PdfReader(pdf).pages
        self.assertEqual(len(pages), 3)
        for n, page in enumerate(pages, 1):
            self.assertIn(f'Slide {n}', page.extract_text())
            self.assertNotIn('NOTES MUST', page.extract_text())

    def test_pdf_region_allocates_only_crop(self):
        source = self.pdf()
        import pypdfium2 as pdfium
        original = pdfium.PdfBitmap.new_native
        allocations = []
        def allocate(w, h, **kwargs):
            allocations.append((w, h))
            return original(w, h, **kwargs)
        original_render = pdfium.PdfPage.render
        def render(page, **kwargs):
            return original_render(page, bitmap_maker=allocate, **kwargs)
        with patch.object(pdfium.PdfPage, 'render', render):
            result = self.call(source, long_edge_px=3200, crop=dict(left=.1, top=.1, right=.2, bottom=.2))[0]
        self.assertEqual(allocations, [(3200, 3200)])
        self.assertEqual((result['width'], result['height']), (3200, 3200))
        with self.pixels(result) as image:
            self.assertGreater(image.getpixel((100, 100))[0], 240)

    def test_rotated_pdf_regions(self):
        source = self.pdf(rotate=90)
        for rotation, channel in ((0, 2), (90, None), (180, 1), (270, 0)):
            result = self.call(source, mode='current', rotation=rotation, crop=dict(left=0, top=0, right=.4, bottom=.4))[0]
            with self.pixels(result) as image:
                color = image.getpixel((image.width//2, image.height//2))
                if channel is None:
                    self.assertGreater(min(color), 240)
                else:
                    self.assertEqual(max(range(3), key=lambda i: color[i]), channel)

    def test_outward_rounding_does_not_resize_or_request_narrower_crop(self):
        source = self.pdf()
        with patch.object(Image.Image, 'resize', side_effect=AssertionError('rounding must not resample')):
            result = self.call(source, long_edge_px=1600, crop=dict(left=.05, top=.35, right=.95, bottom=.5))[0]
        self.assertLessEqual(max(result['width'], result['height']), 1602)
        self.assertFalse(result['reduced'])
        self.assertEqual(result['reductionReasons'], [])
        self.assertLessEqual(result['effectiveCrop']['left'], .05)
        self.assertGreaterEqual(result['effectiveCrop']['right'], .95)

    def test_snapshot_absolute_rotation_and_stale_version(self):
        source = self.png()
        self.snapshot(source, rotation=90)
        old = self.records[source]['sourceSha256']
        self.root.joinpath(source).write_bytes(self.root.joinpath(source).read_bytes()+b'changed')
        snapshot = self.call(source, mode='review', rotation=90)[0]
        self.assertEqual((snapshot['width'], snapshot['height']), (400, 600))
        self.assertEqual(snapshot['sourceSha256'], old)
        self.assertEqual(snapshot['representedMatchesCurrent'], 'mismatch')
        restored = self.call(source, mode='review', rotation=0)[0]
        self.assertEqual((restored['width'], restored['height']), (600, 400))
        current = self.call(source, mode='current')[0]
        self.assertNotEqual(current['sourceSha256'], old)
        self.assertEqual(current['currentMatchesRegistered'], 'mismatch')
        with self.assertRaisesRegex(r.RenderError, 'does not match'):
            self.call(source, mode='current', source_sha256=old)

    def test_snapshot_missing_current_reports_unknown(self):
        source = self.png()
        self.snapshot(source)
        (self.root/source).unlink()
        result = self.call(source, mode='review')[0]
        self.assertEqual(result['representedMatchesCurrent'], 'unknown')
        self.assertIsNotNone(result['currentSourceError'])

    def test_missing_snapshot_does_not_fall_back(self):
        source = self.png()
        manifest = self.snapshot(source)
        (manifest.parent/'page.png').unlink()
        for mode in ('auto', 'review'):
            with self.assertRaisesRegex(r.RenderError, 'Do not substitute the current source') as raised:
                self.call(source, mode=mode)
            self.assertEqual(raised.exception.code, 'rendered_page_not_found')

    def test_missing_registered_manifest_has_specific_state_error(self):
        source = self.png()
        manifest = self.snapshot(source)
        manifest.unlink()
        before = self.registry.read_bytes()
        for mode in ('auto', 'review'):
            with self.assertRaisesRegex(r.RenderError, 'registered OCR manifest is unavailable') as raised:
                self.call(source, mode=mode)
            self.assertEqual(raised.exception.code, 'invalid_ocr_state')
        self.assertEqual(self.registry.read_bytes(), before)
        self.assertEqual(self.call(source, mode='current')[0]['origin'], 'current_source')

    def test_long_review_paths_round_trip_without_changing_project_pointers(self):
        # The project itself fits a normal Windows path. Adding the two
        # fingerprint directories takes even a small review image past MAX_PATH.
        import shutil
        root = local_io_root(self.root)
        self.assertEqual(local_io_root(root), root)
        if os.name == 'nt':
            self.assertEqual(root.drive, '\\\\?\\' + self.root.drive)
            self.assertEqual(str(local_io_root(Path(r'\\server\share\folder'))), r'\\?\UNC\server\share\folder')
        else:
            self.assertEqual(root, self.root)
        source = self.png('עמוד-' + 'proofpage' * 11 + '.png')
        before = r.digest(self.root / source)
        try:
            # Prepare pixels for review locally. No model or OCR service is called.
            result = subprocess.run([sys.executable, '-B', str(TOOLS / 'ocr-source.py'),
                '--project-root', str(self.root), '--source', source, '--agent-vision'],
                capture_output=True, timeout=45)
            self.assertEqual(result.returncode, 0, result.stderr[-1000:])
            record = json.loads(self.registry.read_text(encoding='utf-8'))['sources'][source]
            queue = record['ocrPending']['reviewQueuePath']
            self.assertTrue(queue.startswith('.editorlm/processed/'))
            self.assertNotIn('\\', queue)
            self.assertGreater(len(str(self.root / queue)), 260)
            self.assertTrue((root / queue).is_file())
            image = self.call(source, mode='review')[0]
            self.assertEqual((image['width'], image['height']), (600, 400))
            self.assertEqual(r.digest(self.root / source), before)
            self.assertEqual(r.managed_path(self.root, queue), root / queue)
        finally:
            processed = root / '.editorlm' / 'processed'
            if processed.exists():
                shutil.rmtree(processed)

    def test_selectable_pdf_page(self):
        source = self.pdf(pages=2)
        pointer = self.root/'.editorlm/processed/test/ocr/manifest.json'
        pointer.parent.mkdir(parents=True)
        pointer.write_text(json.dumps(dict(sourceBinding=source_content_binding(self.records[source]), sourcePath=source, sourceFingerprint=self.records[source]['sourceSha256'], pages=[dict(page=1, mode='selectable')])))
        self.records[source]['lastProcessed'] = dict(ocrManifestPath=pointer.relative_to(self.root).as_posix())
        self.save()
        self.assertEqual(self.call(source)[0]['origin'], 'current_source')
        with self.assertRaisesRegex(r.RenderError, 'No OCR snapshot'):
            self.call(source, mode='review')

    def test_exif_orientation(self):
        out = io.BytesIO()
        with Image.new('RGB', (600, 400), 'red') as image:
            exif = Image.Exif()
            exif[274] = 6
            image.save(out, format='JPEG', exif=exif)
        source = self.register('exif.jpg', out.getvalue())
        result = self.call(source)[0]
        self.assertEqual((result['width'], result['height']), (400, 600))

    def test_tiff_frames_and_sheet(self):
        out = io.BytesIO()
        frames = [Image.new('RGB', (80, 40), color) for color in ('red', 'white', 'blue')]
        frames[0].save(out, format='TIFF', save_all=True, append_images=frames[1:])
        source = self.register('frames.tiff', out.getvalue())
        spec = importlib.util.spec_from_file_location('ocr', TOOLS/'ocr-source.py')
        ocr = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ocr)
        reference = ocr.image_frames(self.root/source)
        for index, expected in enumerate(reference, 1):
            result = r.execute(self.root, dict(source=source, page=index, mode='current'), str(uuid.uuid4()), os.getpid())['images'][0]
            with self.pixels(result) as actual:
                self.assertEqual(actual.tobytes(), expected.tobytes())
            expected.close()
        sheet = self.sheet(source, 2, 3)
        self.assertEqual([c['page'] for c in sheet['cells']], [2, 3])
        self.assertEqual(sheet['mimeType'], 'image/jpeg')
        self.assertTrue(sheet['navigationOnly'])
        for frame in frames:
            frame.close()

    def test_crop_validation_and_limits(self):
        source = self.png()
        for crop in (dict(left=-.1, top=0, right=1, bottom=1), dict(left=.5, top=0, right=.5, bottom=1), dict(left=float('nan'), top=0, right=1, bottom=1)):
            with self.assertRaises(r.RenderError):
                self.call(source, crop=crop)
        with self.assertRaises(r.RenderError):
            self.call(source, crop=r.FULL, crops=[r.FULL])
        with self.assertRaises(r.RenderError):
            self.call(source, crops=[r.FULL]*7)
        self.assertEqual(len(self.call(source, crops=[r.FULL]*6)), 6)
        with self.assertRaises(r.RenderError):
            self.sheet(source, 1, 11)
        with self.assertRaises(r.RenderError):
            self.sheet(source, 1, 2)

    def test_encoding_reduction(self):
        source = self.png(size=(1800, 1800))
        self.assertTrue(self.call(source)[0]['reduced'])
        image = Image.effect_noise((1200, 1200), 100).convert('RGB')
        meta = dict(scale=1, reduced=False, reductionReasons=[])
        content = r.encode(image, meta, 'image/png', 400_000)
        self.assertLessEqual(len(content), 400_000)
        self.assertTrue(meta['reduced'])
        self.assertIn('payload_limit', meta['reductionReasons'])

    def test_version_change_during_render(self):
        source = self.png()
        original = r.render_region
        def render(*args):
            image, meta = original(*args)
            with (self.root/source).open('ab') as f:
                f.write(b'change')
            return image, meta
        with patch.object(r, 'render_region', render):
            with self.assertRaisesRegex(r.RenderError, 'changed during'):
                self.call(source)

    def test_manifest_change_during_render(self):
        source = self.png()
        manifest = self.snapshot(source)
        original = r.render_region
        def render(*args):
            result = original(*args)
            manifest.write_text(manifest.read_text()+' ')
            return result
        with patch.object(r, 'render_region', render):
            with self.assertRaisesRegex(r.RenderError, 'changed during'):
                self.call(source, mode='review')

    def test_cache_reuse_and_active_lease(self):
        source = self.png()
        first = self.call(source)[0]
        with patch.object(r, 'render_region', side_effect=AssertionError('must reuse cache')):
            second = self.call(source)[0]
        self.assertEqual(first['imagePath'], second['imagePath'])
        cache = self.root/'.editorlm/tmp/render'
        with patch.object(r, 'CACHE_BYTES', 1):
            with self.assertRaisesRegex(r.RenderError, 'Active render'):
                r.prune(cache)
        self.assertTrue((self.root/first['imagePath']).exists())
        for lease in cache.glob('.leases/*.json'):
            lease.unlink()
        with patch.object(r, 'CACHE_BYTES', 1):
            r.prune(cache)
        self.assertFalse((self.root/first['imagePath']).exists())

    def test_cache_corruption(self):
        source = self.png()
        first = self.call(source)[0]
        (self.root/first['imagePath']).write_bytes(b'bad')
        with self.assertRaisesRegex(r.RenderError, 'Cached image is damaged'):
            self.call(source)

    def test_ten_page_contact_sheet(self):
        source = self.pdf(pages=10)
        result = self.sheet(source, 1, 10)
        self.assertEqual(len(result['cells']), 10)
        self.assertLessEqual(max(result['width'], result['height']), 2400)
        self.assertEqual(result['sourceLabel'], f'Source {self.records[source]["sourceSha256"][:12]} | pages 1-10')

    def test_large_raster_and_snapshot_full_page_and_crop(self):
        source = self.png(size=(5000, 5000))
        self.snapshot(source)
        for mode in ('current', 'review'):
            full = self.call(source, mode=mode)[0]
            self.assertEqual((full['width'], full['height']), (1600, 1600))
            self.assertTrue(full['reduced'])
            crop = self.call(source, mode=mode, crop=dict(left=0, top=0, right=.1, bottom=.1))[0]
            self.assertEqual((crop['width'], crop['height']), (500, 500))
            self.assertFalse(crop['reduced'])
            with self.pixels(crop) as image:
                self.assertEqual(image.getpixel((250, 250)), (255, 0, 0))

    def test_contact_sheet_labels_distinguish_source_versions_and_ranges(self):
        first = self.png(name='first.png')
        second = self.png(name='second.png', size=(300, 200))
        a, b = self.sheet(first, 1, 1), self.sheet(second, 1, 1)
        self.assertNotEqual(a['sourceLabel'], b['sourceLabel'])
        self.assertIn(a['sourceSha256'][:12], a['sourceLabel'])
        self.assertTrue(a['sourceLabel'].isascii())
        with self.pixels(a) as image_a, self.pixels(b) as image_b:
            self.assertNotEqual(image_a.crop((0, 0, 600, 70)).tobytes(), image_b.crop((0, 0, 600, 70)).tobytes())

    def test_snapshot_change_during_render(self):
        source = self.png()
        manifest = self.snapshot(source)
        original = r.render_region
        def render(*args):
            result = original(*args)
            with (manifest.parent/'page.png').open('ab') as stream:
                stream.write(b'changed')
            return result
        with patch.object(r, 'render_region', render):
            with self.assertRaisesRegex(r.RenderError, 'changed during'):
                self.call(source, mode='review')

    def test_cache_lru_and_dead_lease(self):
        source = self.png()
        first = self.call(source, rotation=0)[0]
        second = self.call(source, rotation=90)[0]
        cache = self.root/'.editorlm/tmp/render'
        first_entry = (self.root/first['imagePath']).parent
        second_entry = (self.root/second['imagePath']).parent
        os.utime(first_entry, (1, 1))
        for lease in cache.glob('.leases/*.json'):
            state = json.loads(lease.read_text())
            state['pid'] = 0  # completed/dead owner, safe to reclaim
            lease.write_text(json.dumps(state))
        second_size = sum(p.stat().st_size for p in second_entry.rglob('*') if p.is_file())
        with patch.object(r, 'CACHE_BYTES', second_size+1):
            r.prune(cache)
        self.assertFalse(first_entry.exists())
        self.assertTrue(second_entry.exists())
        self.assertEqual(list(cache.glob('.leases/*.json')), [])

    def test_failed_cache_publication_removes_partial_files(self):
        source = self.png()
        replace = Path.replace
        def broken(path, target):
            if path.name == 'result.json.tmp':
                raise OSError('simulated write failure')
            return replace(path, target)
        with patch.object(Path, 'replace', broken):
            with self.assertRaisesRegex(OSError, 'simulated'):
                self.call(source)
        self.assertEqual(list((self.root/'.editorlm/tmp/render').rglob('*.png')), [])
        self.assertEqual(list((self.root/'.editorlm/tmp/render').rglob('*.tmp')), [])

    def test_long_source_path_renders_and_returns_only_relative_pointers(self):
        base = r.local_io_root(self.root)
        name = self.png()
        with tempfile.TemporaryDirectory(dir=base / 'sources') as folder:
            file = Path(folder) / ('a' * 110) / ('b' * 110) / 'תצוגה.png'
            file.parent.mkdir(parents=True)
            (base / name).rename(file)
            self.assertGreater(len(str(file)), 260)
            source = file.relative_to(base).as_posix()
            self.records[source] = self.records.pop(name)
            self.save()
            first = self.call(source)[0]
            self.assertEqual(first['source'], source)
            self.assertEqual(first['sourceSha256'], r.digest(file))
            self.assertTrue(first['imagePath'].startswith('.editorlm/tmp/render/'))
            self.assertTrue((base / first['imagePath']).is_file())
            self.assertEqual(first['imagePath'], self.call(source)[0]['imagePath'])

    def test_first_render_waits_for_each_cache_level_before_resolving(self):
        source = self.png()
        temp = r.local_io_root(self.root) / '.editorlm/tmp'
        cache = temp / 'render'
        resolve, mkdir = Path.resolve, Path.mkdir
        arrivals = []

        def arriving_first(path, *args, **kwargs):
            if path == temp and not temp.exists():
                mkdir(temp)
                arrivals.append('created')
            return mkdir(path, *args, **kwargs)

        def check_existing(path, *args, **kwargs):
            if path == cache:
                self.assertTrue(cache.is_dir(), 'Resolving a missing cache races parent creation on Windows')
            return resolve(path, *args, **kwargs)

        with patch.object(Path, 'resolve', check_existing), patch.object(Path, 'mkdir', arriving_first):
            result = self.call(source)[0]
        self.assertEqual(arrivals, ['created'])
        self.assertTrue((self.root/result['imagePath']).is_file())

    def test_render_cache_rejects_redirected_ancestors_before_creating_children(self):
        for name in ['.editorlm', '.editorlm/tmp', '.editorlm/tmp/render']:
            entry = self.root / name
            original = Path.is_symlink
            with patch.object(Path, 'is_symlink', lambda path: path == entry or original(path)):
                with self.assertRaisesRegex(r.RenderError, 'must not be redirected'):
                    r.render_cache(self.root)
            self.assertFalse((self.root / '.editorlm/tmp/render').exists())

    def test_interrupted_embedded_image_publication_is_retryable_and_never_overwrites_different_bytes(self):
        directory = ensure_managed_directory(self.root, 'processed', 'fixture', 'images')
        target = directory / 'image.png'
        data = (self.root / self.png()).read_bytes()
        create = tempfile.NamedTemporaryFile

        def partial(*args, **kwargs):
            output = create(*args, **kwargs)
            output.write(data[:16])
            output.write = lambda _: (_ for _ in ()).throw(OSError('interrupted'))
            return output

        with patch.object(tempfile, 'NamedTemporaryFile', partial):
            with self.assertRaisesRegex(OSError, 'interrupted'):
                publish_immutable(target, data, 'conflict')
        self.assertEqual(list(directory.iterdir()), [])
        publish_immutable(target, data, 'conflict')
        publish_immutable(target, data, 'conflict')
        with self.assertRaisesRegex(ValueError, 'conflict'):
            publish_immutable(target, b'other', 'conflict')
        self.assertEqual(target.read_bytes(), data)
        self.assertEqual(list(directory.iterdir()), [target])

    def test_new_managed_output_levels_are_bounded_and_may_be_created_concurrently(self):
        from concurrent.futures import ThreadPoolExecutor
        for bad in ('', '..', 'a/b', 'c:', 'a\\b'):
            with self.assertRaises(ValueError):
                ensure_managed_directory(self.root, 'processed', bad)
        self.assertFalse((self.root / '.editorlm/processed').exists())
        for parts in [('processed', 'fixture', 'images'), ('derived', 'source-pages')]:
            def publish(_):
                destination = ensure_managed_directory(self.root, *parts)
                publish_immutable(destination / 'image', b'synthetic', 'conflict')
            with ThreadPoolExecutor(max_workers=6) as pool:
                list(pool.map(publish, range(12)))
            expected = (self.root / '.editorlm').joinpath(*parts) / 'image'
            self.assertEqual(list(expected.parent.iterdir()), [expected])
            self.assertEqual(expected.read_bytes(), b'synthetic')

    def test_concurrent_processes_protect_outputs(self):
        source = self.png()
        command = [sys.executable, '-B', str(TOOLS/'render-source-page.py'), '--project-root', str(self.root),
                   '--owner-pid', str(os.getpid())]
        children = []
        for rotation in (0, 90, 180):
            children.append(subprocess.Popen(command+['--lease', str(uuid.uuid4()), '--request',
                               json.dumps(dict(source=source, page=1, rotation=rotation))],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True))
        try:
            outputs = [child.communicate(timeout=20) for child in children]
            for child, (stdout, stderr) in zip(children, outputs):
                self.assertEqual(child.returncode, 0, stderr)
                result = json.loads(stdout)['images'][0]
                self.assertTrue((self.root/result['imagePath']).is_file())
            leases = list((self.root/'.editorlm/tmp/render/.leases').glob('*.json'))
            self.assertEqual(len(leases), 3)
            with patch.object(r, 'CACHE_BYTES', 1):
                with self.assertRaises(r.RenderError):
                    r.prune(self.root/'.editorlm/tmp/render')
        finally:
            for child in children:
                if child.poll() is None:
                    child.kill()
                child.communicate()

    def test_source_scope_and_path_escape(self):
        source = self.png()
        for invalid in ('../image.png', 'sources/../image.png', 'sources/templates/image.png'):
            with self.assertRaises(ValueError):
                self.call(invalid)
        # Junctions/symlinks require privileges on some Windows hosts.
        target = self.root/'sources/link.png'
        try:
            target.symlink_to(Path(__file__).resolve())
        except OSError:
            return
        self.records['sources/link.png'] = {}
        self.save()
        with self.assertRaises(ValueError):
            self.call('sources/link.png')


if __name__ == '__main__':
    unittest.main()
