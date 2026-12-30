"""Synthetic Azure fixtures: no account, provider call or personal source."""
import hashlib
import importlib.util
import io
import json
import os
import sqlite3
from pathlib import Path
import sys
import tempfile
import unittest
import uuid
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'resources/project-shell/tools'))
sys.path.insert(0,str(ROOT/'gateway/ocr-service'))
import azure_ocr
from azure_ocr_layout import reconstruct, handwriting_quality
from service import Service, Fault
from app import Application

def uid(): return str(uuid.uuid4())
def line(text,x,y,w=1): return dict(content=text,polygon=[x,y,x+w,y,x+w,y+.2,x,y+.2])
def page(lines=None): return dict(pageNumber=1,width=8.5,height=11,unit='inch',angle=0,lines=lines or [line('Synthetic evidence',1,1,5)],words=[])
def result(): return dict(status='succeeded',analyzeResult=dict(modelId=azure_ocr.MODEL,apiVersion=azure_ocr.API_VERSION,pages=[page()]))

def acknowledge_fixture(folder):
    target=folder/'batch-0000.result.json'
    job=dict(id=uid(),phase='acknowledged',failures=0,retryAt=0,resultSha256=azure_ocr.digest(target))
    azure_ocr.write_json(folder/'batch-0000.job.json',job)
    return job

class Provider:
    host='synthetic.cognitiveservices.azure.com'
    def __init__(self): self.calls=0; self.deleted=[]; self.error=None; self.value=result()
    def submit(self,*args):
        self.calls+=1
        if self.error: raise self.error
        return uid()
    def poll(self,*args): return self.value
    def delete(self,id): self.deleted.append(id)

class Policy:
    service_id='820d1b03-d6cf-4d1a-88bf-41d8f124d5af'
    deployment_id='credits-new-azure:abcdefghijklmnopqrst:https://test-account.editorlm.com'
    def __init__(self):
        self.owner=uid();self.reserved={};self.captured={};self.released=set();self.denied=False
        self.states={};self.attempts={};self.deliveries={};self.rejections={};self.capture_calls=0
    def authenticate(self,token):
        if token!='valid': raise Fault('azure_ocr_authentication_required',401)
        return self.owner
    def admit(self,owner,job=None):
        if self.denied: raise Fault('azure_ocr_consent_required',403)
    def reserve(self,owner,id,sha,pages,locale):
        self.admit(owner);self.reserved[id]=pages
        return dict(state=self.states.setdefault(id,'reserved'))
    def dispatch(self,owner,id,attempt_id,uncertain=False):
        if uncertain:
            self.states[id]='uncertain';return dict(dispatch_permitted=False,attempt_state='uncertain')
        if attempt_id in self.attempts:return dict(dispatch_permitted=False,attempt_state='permitted')
        assert self.states[id]=='reserved'
        self.attempts[attempt_id]=id;self.states[id]='dispatched'
        return dict(dispatch_permitted=True,attempt_state='permitted')
    def reject(self,owner,id,attempt_id,status,sha):
        assert status==429 and self.attempts[attempt_id]==id
        if attempt_id in self.rejections:assert self.rejections[attempt_id]==sha
        else:self.rejections[attempt_id]=sha;self.states[id]='reserved'
        return dict(rejected=True)
    def delivery(self,owner,id,sha,pages):
        if id in self.deliveries:assert self.deliveries[id]==(sha,pages)
        self.deliveries[id]=(sha,pages)
    def capture(self,owner,id,sha):
        assert self.deliveries[id][0]==sha
        self.captured[id]=self.deliveries[id][1];self.states[id]='settled';self.capture_calls+=1
    def release(self,owner,id,outcome,sha):self.released.add(id);self.states[id]='released'
    def receipt(self,owner,id):return dict(state=self.states[id])

class AzureOcrTests(unittest.TestCase):
    def handwriting_fixture(self, count=4, weak=3, classification=.9, confidence=.69):
        raw=page()
        # Global Azure offsets need not be Python character indexes or start at 0.
        raw['words']=[dict(content='מילה',confidence=confidence if i<weak else .99,
                           span=dict(offset=1000+i*5,length=4)) for i in range(count)]
        styles=[dict(isHandwritten=True,confidence=classification,spans=[dict(offset=1000,length=count*5)])]
        return raw,styles

    def test_handwriting_threshold_boundaries_and_separate_confidences(self):
        for count,weak,classification,confidence,expected in [
                (4,3,.9,.69,True),(3,2,.9,.69,True),(2,2,1,.1,False),
                (3,1,1,.1,False),(10,2,1,.1,False),(9,2,1,.1,True),
                (4,3,.899,.1,False),(4,3,1,.7,False),(30,30,1,.1,True)]:
            with self.subTest(count=count,weak=weak,classification=classification,confidence=confidence):
                raw,styles=self.handwriting_fixture(count,weak,classification,confidence)
                self.assertEqual(handwriting_quality(raw,styles)['reviewRequired'],expected)

    def test_handwriting_words_are_not_diluted_by_print_or_counted_twice(self):
        raw,styles=self.handwriting_fixture()
        raw['words'] += [dict(content='Printed',confidence=.99,span=dict(offset=5000+i*8,length=7)) for i in range(500)]
        raw['words'] += [dict(content=t,confidence=.1,span=dict(offset=1001,length=1)) for t in ['!', '־', 'ְ']]
        styles += styles + [dict(isHandwritten=False,confidence=1,spans=[dict(offset=0,length=10000)])]
        self.assertEqual(handwriting_quality(raw,styles),dict(contentTokenCount=4,lowContentTokenCount=3,lowContentRate=.75,reviewRequired=True))
        raw['words'][0]['content']='12'
        self.assertEqual(handwriting_quality(raw,styles)['contentTokenCount'],4)

    def test_missing_or_invalid_optional_styles_add_no_obligation(self):
        raw,styles=self.handwriting_fixture()
        for values in [None,[],[None], [dict(isHandwritten=True,confidence=float('nan'),spans=[])],
                       [dict(isHandwritten=True,confidence=1,spans=[dict(offset=-1,length=10000)])]]:
            self.assertFalse(handwriting_quality(raw,values)['reviewRequired'])
        for word in raw['words']:word.pop('span')
        self.assertFalse(handwriting_quality(raw,styles)['reviewRequired'])

    def test_handwriting_queue_keeps_text_images_and_completed_reviews(self):
        spec=importlib.util.spec_from_file_location('ocr_handwriting',ROOT/'resources/project-shell/tools/ocr-source.py')
        ocr=importlib.util.module_from_spec(spec);spec.loader.exec_module(ocr)
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);raw,styles=self.handwriting_fixture()
            raw['words'] += [dict(content='Printed',confidence=.99) for _ in range(96)]
            layout=reconstruct(raw);layout['handwritingQuality']=handwriting_quality(raw,styles)
            (root/'layout.json').write_text(json.dumps(layout));(root/'raw.json').write_text(json.dumps(raw))
            (root/'text.txt').write_text('Canonical text remains usable and embedding must not wait.')
            before={p.name:p.read_bytes() for p in root.iterdir()}
            record=dict(page=1,mode='ocr',provider='azure-document-intelligence',rawLayoutPath='layout.json',rawAzurePath='raw.json',rawTextPath='text.txt',reviewImage={'kind':'source-page'})
            manifest=dict(pages=[record],sourcePath='sources/test.pdf',sourceFingerprint='a'*64)
            queue=ocr.build_review_queue(root,manifest,{})
            self.assertEqual(queue[0]['reasons'],['azure-handwriting-low-confidence'])
            self.assertFalse(queue[0]['ocrUnusable']);self.assertNotIn('imagePath',queue[0])
            self.assertEqual(record['ocrQuality']['contentTokenCount'],100)
            for status in ['confirmed','corrected','unresolved']:
                self.assertEqual(ocr.build_review_queue(root,manifest,{'page-0001':{'status':status}}),[])
            self.assertEqual({p.name:p.read_bytes() for p in root.iterdir()},before)

    def test_saved_handwriting_is_bound_to_source_batch_and_exact_raw_page(self):
        spec=importlib.util.spec_from_file_location('ocr_handwriting_cached',ROOT/'resources/project-shell/tools/ocr-source.py')
        ocr=importlib.util.module_from_spec(spec);spec.loader.exec_module(ocr)
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);raw,styles=self.handwriting_fixture()
            raw['words'] += [dict(content='Printed',confidence=.99) for _ in range(96)]
            binding=dict(sourceId=uid(),versionId='v1',sourceSha256='a'*64)
            job=root/'.editorlm/ocr-jobs'/uid();job.mkdir(parents=True)
            request=dict(binding=binding,batches=[dict(pages=[7],result='batch-0000.result.json')])
            (job/'request.json').write_text(json.dumps(request))
            provider=result();provider['analyzeResult'].update(pages=[raw],styles=styles,stringIndexType='textElements')
            (job/'batch-0000.result.json').write_text(json.dumps(provider))
            (root/'layout.json').write_text(json.dumps(reconstruct(raw)));(root/'raw.json').write_text(json.dumps(raw));(root/'text.txt').write_text('Synthetic text')
            record=dict(page=7,mode='ocr',provider='azure-document-intelligence',rawLayoutPath='layout.json',rawAzurePath='raw.json',rawTextPath='text.txt',imagePath='unused.png')
            manifest=dict(pages=[record],sourcePath='sources/test.pdf',sourceFingerprint='a'*64,sourceBinding=binding)
            before={p.relative_to(root).as_posix():p.read_bytes() for p in root.rglob('*') if p.is_file()}
            with patch.object(azure_ocr,'prepare',side_effect=AssertionError('No new OCR')):
                self.assertEqual(ocr.build_review_queue(root,manifest,{})[0]['reasons'],['azure-handwriting-low-confidence'])
                manifest['sourceBinding']=dict(binding,versionId='other')
                self.assertEqual(ocr.build_review_queue(root,manifest,{}),[])
                manifest['sourceBinding']=binding
                changed=dict(raw,angle=1);(root/'raw.json').write_text(json.dumps(changed))
                self.assertEqual(ocr.build_review_queue(root,manifest,{}),[])
                (root/'raw.json').write_bytes(before['raw.json'])
            self.assertEqual({p.relative_to(root).as_posix():p.read_bytes() for p in root.rglob('*') if p.is_file()},before)

    def test_prepare_retains_handwriting_metadata_without_changing_raw_result(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,EDITORLM_OCR_REQUEST_ID=uid()):
            root=Path(folder);source=root/'test.png'
            with Image.new('RGB',(100,100),'white') as frame:
                frame.save(source);binding=dict(sourceId=uid(),versionId='v1',sourceSha256=azure_ocr.digest(source))
                with self.assertRaises(azure_ocr.AzureOcrPending):azure_ocr.prepare(root,source,binding,{1},[frame])
                raw,styles=self.handwriting_fixture();provider=result()
                provider['analyzeResult'].update(pages=[raw],styles=styles,stringIndexType='utf16CodeUnit')
                target=azure_ocr.job_root(root)/'batch-0000.result.json';target.write_text(json.dumps(provider));before=target.read_bytes()
                acknowledge_fixture(target.parent)
                actual=azure_ocr.prepare(root,source,binding,{1},[frame])
                self.assertEqual(actual[1][0],raw)
                self.assertTrue(actual[1][1]['handwritingQuality']['reviewRequired'])
                self.assertEqual(target.read_bytes(),before)

    def test_layout_retains_numbers_rtl_and_flags_uncertain_associations(self):
        values=[line('מדד',6,1),line('120/80',3,1),line('12:30',1,1)]
        layout=reconstruct(page(values))
        self.assertIn('120/80',layout['text']); self.assertIn('12:30',layout['text'])
        self.assertIn('layout-association-review',layout['reviewReasons'])
        self.assertCountEqual([c['text'] for row in layout['rows'] for c in row],[l['content'] for l in values])

    def test_date_columns_do_not_shift_into_empty_cells(self):
        p=page([line('01/01/26',2,1,.6),line('02/01/26',4,1,.6),line('03/01/26',6,1,.6),
                line('Pulse',.2,2,.8),line('70',2,2,.4),line('90',6,2,.4)])
        cells=[c for row in reconstruct(p)['rows'] for c in row]
        self.assertEqual(next(c for c in cells if c['text']=='90')['candidateColumn'].strip(),'03/01/26')
        self.assertEqual(next(c for c in cells if c['text']=='70')['candidateColumn'].strip(),'01/01/26')

    def test_empty_low_confidence_and_medication_are_reviewed(self):
        p=page();p['lines']=[]
        self.assertIn('empty-output',reconstruct(p)['reviewReasons'])
        p=page([line('תרופות',1,1)]);p['words']=[dict(content='50',confidence=.69)]
        self.assertEqual(reconstruct(p)['reviewReasons'],['azure-low-confidence','medication-status-review'])
        p['lines'][0]['polygon'][0]=float('nan')
        with self.assertRaises(ValueError): reconstruct(p)

    def test_confidence_gate_matches_strict_twenty_percent_below_seventy(self):
        spec=importlib.util.spec_from_file_location('ocr_azure_threshold', ROOT/'resources/project-shell/tools/ocr-source.py')
        ocr=importlib.util.module_from_spec(spec);spec.loader.exec_module(ocr)
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            (root/'raw.txt').write_text('Synthetic evidence',encoding='utf-8')
            for low_count, confidence, expected in [(0,.69,False),(19,.69,False),(20,.69,False),(21,.69,True),(100,.7,False)]:
                with self.subTest(low_count=low_count,confidence=confidence):
                    p=page();p['words']=[dict(content=f'word{i}',confidence=confidence if i<low_count else .99) for i in range(100)]
                    layout=reconstruct(p)
                    self.assertEqual('azure-low-confidence' in layout['reviewReasons'],expected)
                    self.assertEqual(len(layout['lowConfidenceRegions']),low_count if confidence<.7 else 0)
                    # The queue must also correct an old cached, over-sensitive reason.
                    layout['reviewReasons']=['azure-low-confidence']
                    (root/'layout.json').write_text(json.dumps(layout),encoding='utf-8')
                    record=dict(page=1,mode='ocr',provider='azure-document-intelligence',rawLayoutPath='layout.json',rawTextPath='raw.txt',imagePath='page.png')
                    queue=ocr.build_review_queue(root,dict(pages=[record], sourcePath='sources/test.pdf', sourceFingerprint='a'*64),{})
                    self.assertEqual(bool(queue),expected)
                    self.assertEqual('azure-low-confidence' in record['ocrReviewReasons'],expected)

    def test_independent_prose_columns_are_not_interleaved(self):
        lines=[line('Heading',1,.2,6)]
        for n in range(3):
            lines.extend([line(f'Left {n}: a complete independent prose sentence.',.2,n+1,3),
                          line(f'Right {n}: another independent prose sentence.',4.5,n+1,3)])
        text=reconstruct(page(lines))['text']
        self.assertLess(text.index('Heading'),text.index('Left 0'))
        self.assertLess(text.index('Left 2'),text.index('Right 0'))

    def test_initial_queue_uses_only_legacy_text_quality_not_layout_or_medication_flags(self):
        spec=importlib.util.spec_from_file_location('ocr_legacy_rules', ROOT/'resources/project-shell/tools/ocr-source.py')
        ocr=importlib.util.module_from_spec(spec);spec.loader.exec_module(ocr)
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            cases=[('Readable medication table',20,False),('Readable medication table',21,True),('',0,True),('@@@@@@ word',0,True)]
            for text,low_count,expected in cases:
                raw=page([line(text,1,1)])
                raw['words']=[dict(content='word',confidence=.69 if i<low_count else .99) for i in range(100)]
                # Punctuation never diluted the legacy content-word denominator.
                raw['words'] += [dict(content='###',confidence=.99) for _ in range(100)]
                layout=reconstruct(raw)
                layout['reviewReasons']=['layout-association-review','medication-status-review','layout-overlap','layout-merged-cells-review']
                (root/'layout.json').write_text(json.dumps(layout));(root/'raw.json').write_text(json.dumps(raw))
                (root/'text.txt').write_text('Retained canonical text; geometry labels must not mask empty output')
                before={p.name:p.read_bytes() for p in root.iterdir()}
                record=dict(page=1,mode='ocr',provider='azure-document-intelligence',rawAzurePath='raw.json',rawLayoutPath='layout.json',rawTextPath='text.txt',imagePath='page.png')
                manifest=dict(pages=[record],sourcePath='sources/test.pdf',sourceFingerprint='a'*64)
                queue=ocr.build_review_queue(root,manifest,{})
                self.assertEqual(bool(queue),expected,(text,low_count))
                self.assertEqual(record['ocrQuality']['contentTokenCount'],100)
                self.assertFalse(set(record['ocrReviewReasons']) & set(layout['reviewReasons']))
                self.assertEqual(ocr.build_review_queue(root,manifest,{'page-0001':{'status':'confirmed'}}),[])
                self.assertEqual({p.name:p.read_bytes() for p in root.iterdir()},before)

    def test_explicit_vision_is_not_silently_completed_by_legacy_ocr_rules(self):
        spec=importlib.util.spec_from_file_location('ocr_vision_rules', ROOT/'resources/project-shell/tools/ocr-source.py')
        ocr=importlib.util.module_from_spec(spec);spec.loader.exec_module(ocr)
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);(root/'text.txt').write_text('')
            record=dict(page=1,mode='agent-vision',rawTextPath='text.txt',imagePath='page.png')
            queue=ocr.build_review_queue(root,dict(pages=[record],sourcePath='sources/test.pdf',sourceFingerprint='a'*64),{})
            self.assertEqual(queue[0]['reasons'],['agent-vision-transcription'])

    def test_word_spans_split_merged_cells_without_reversing_numbers(self):
        p=page([dict(line('Dose 12.5',1,1,6),spans=[dict(offset=0,length=9)])])
        p['words']=[dict(content='Dose',polygon=line('',1,1)['polygon'],span=dict(offset=0,length=4),confidence=.99),
                    dict(content='12.5',polygon=line('',6,1)['polygon'],span=dict(offset=5,length=4),confidence=.99)]
        layout=reconstruct(p)
        self.assertEqual([c['text'] for c in layout['rows'][0]],['Dose','12.5'])
        self.assertIn('layout-merged-cells-review',layout['reviewReasons'])

    def test_rotation_keeps_original_polygons_and_order(self):
        p=page([line('Rotated',1,1)]);p['angle']=90
        layout=reconstruct(p)
        self.assertEqual(layout['rows'][0][0]['polygon'],p['lines'][0]['polygon'])
        self.assertEqual(layout['text'],'Rotated');self.assertEqual(layout['angle'],90)

    def test_rotation_maps_low_confidence_boxes_to_the_review_image(self):
        from PIL import Image
        p=page();p['angle']=90;p['words']=[dict(content='word',confidence=.5,polygon=[1,2,3,2,3,4,1,4])]
        layout=reconstruct(p)
        with Image.new('RGB',(850,1100)) as image:
            oriented,rotation=azure_ocr.orient_review_image(image,layout)
            self.assertEqual(rotation,270);self.assertEqual(oriented.size,(1100,850));oriented.close()
        self.assertEqual(layout['lowConfidenceRegions'][0]['bbox'],dict(left=200,top=550,width=200,height=200))
        self.assertEqual(layout['lowConfidenceRegions'][0]['polygon'],p['words'][0]['polygon'])

    def test_language_hints_are_separate_from_unrestricted_automatic_recognition(self):
        self.assertIsNone(azure_ocr.language_selection('auto')['locale'])
        self.assertEqual(azure_ocr.language_selection('fra')['locale'],'fr')
        self.assertEqual(azure_ocr.language_selection('ara')['locale'],'ar')
        self.assertEqual(azure_ocr.language_selection('rus')['locale'],'ru')
        self.assertIsNone(azure_ocr.language_selection('heb+eng')['locale'])
        with self.assertRaisesRegex(ValueError,'language_unsupported'): azure_ocr.language_selection('zzz')

    def test_every_existing_image_format_preserves_frames_and_source_bytes(self):
        from PIL import Image
        from image_rendering import image_frames
        for extension in ('png','jpg','jpeg','bmp','tif','tiff','webp'):
            with self.subTest(extension=extension), tempfile.TemporaryDirectory() as d, patch.dict(os.environ,EDITORLM_OCR_REQUEST_ID=uid()):
                root=Path(d);source=root/f'source.{extension}'
                with Image.new('RGB',(100,150),'white') as im:
                    if extension in ('tif','tiff'): im.save(source,save_all=True,append_images=[im.copy()])
                    else: im.save(source)
                original=source.read_bytes();frames=image_frames(source);count=len(frames)
                binding=dict(sourceId=uid(),versionId='v1',sourceSha256=azure_ocr.digest(source))
                with self.assertRaises(azure_ocr.AzureOcrPending): azure_ocr.prepare(root,source,binding,set(range(1,count+1)),frames)
                with Image.open(azure_ocr.job_root(root)/'batch-0000.payload') as payload:
                    self.assertEqual(payload.format,'TIFF');self.assertEqual(payload.n_frames,count)
                self.assertEqual(source.read_bytes(),original)
                for frame in frames: frame.close()

    def test_visible_pdf_annotations_are_flattened_before_upload(self):
        from pypdf import PdfWriter,PdfReader
        from pypdf.annotations import Rectangle
        from image_rendering import render_pdf_page
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);source=root/'annotations.pdf';writer=PdfWriter();writer.add_blank_page(width=200,height=300)
            writer.add_annotation(0,Rectangle(rect=(20,20,100,100),interior_color='ff0000'))
            writer.write(source);writer.close();before=source.read_bytes()
            output=PdfWriter();azure_ocr.append_pdf_page(output,PdfReader(source),1,source,root)
            payload=root/'payload.pdf';output.write(payload);output.close()
            self.assertFalse(PdfReader(payload).pages[0].get('/Annots'))
            with render_pdf_page(source,0,300) as a, render_pdf_page(payload,0,300) as b:
                # Canvas rounding can add one border pixel; visible annotation
                # remains red in both outputs and original bytes are unchanged.
                self.assertEqual(a.getpixel((200,900)),b.getpixel((200,900)))
                self.assertEqual(a.getpixel((200,900)),(255,0,0))
            self.assertEqual(source.read_bytes(),before)

    def test_rotation_only_pdf_is_normalized_without_rasterizing(self):
        from pypdf import PdfWriter,PdfReader
        from pypdf.generic import DecodedStreamObject,NameObject
        from image_rendering import render_pdf_page
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            for rotation in [90,180,270]:
                with self.subTest(rotation=rotation):
                    source=root/'rotated.pdf';writer=PdfWriter();pg=writer.add_blank_page(width=144,height=216)
                    pg.rotate(rotation)
                    content=DecodedStreamObject();content.set_data(b'1 0 0 rg 12 24 48 72 re f 0 0 1 rg 80 110 36 90 re f')
                    pg[NameObject('/Contents')]=writer._add_object(content)
                    writer.write(source);writer.close();before=source.read_bytes()
                    with patch('image_rendering.render_pdf_page',side_effect=AssertionError('Rotation alone must not rasterize')):
                        output=PdfWriter();azure_ocr.append_pdf_page(output,PdfReader(source),1,source,root)
                        payload=root/'normalized.pdf';output.write(payload);output.close()
                    normalized=PdfReader(payload).pages[0]
                    self.assertEqual(normalized.rotation,0)
                    self.assertEqual(source.read_bytes(),before)
                    with render_pdf_page(source,0,144) as original,render_pdf_page(payload,0,144) as actual:
                        self.assertEqual(actual.size,original.size)
                        self.assertEqual(actual.tobytes(),original.tobytes())

    def test_prepared_review_pixels_are_reused_or_rotated_once(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);prepared=root/'prepared.png';target=root/'review.png'
            with Image.new('RGB',(85,110),'white') as image:
                image.putpixel((10,20),(255,0,0));image.save(prepared)
            layout=reconstruct(page())
            with patch.object(Image.Image,'save',side_effect=AssertionError('Unrotated PNG must not be encoded again')):
                self.assertEqual(azure_ocr.publish_review_image(prepared,target,layout),0)
            self.assertEqual(prepared.read_bytes(),target.read_bytes())
            self.assertTrue(layout['reviewImageGeometry']['aligned'])
            layout=reconstruct(dict(page(),angle=-90))
            self.assertEqual(azure_ocr.publish_review_image(prepared,target,layout),90)
            with Image.open(target) as actual, Image.open(prepared) as original:
                expected=original.rotate(-90,expand=True)
                self.assertEqual(actual.size,expected.size)
                self.assertEqual(actual.tobytes(),expected.tobytes())

    def test_pipeline_publishes_prepared_image_without_rendering_or_encoding_again(self):
        from PIL import Image
        from pdf_targeted_review_test import fixture,synthetic_azure_page
        from source_state import create_source_lifecycle,empty_source_registry
        spec=importlib.util.spec_from_file_location('ocr_prepared',ROOT/'resources/project-shell/tools/ocr-source.py')
        ocr=importlib.util.module_from_spec(spec);spec.loader.exec_module(ocr)
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);(root/'sources').mkdir();source=fixture(root/'sources',b'q 560 0 0 730 20 30 cm /I Do Q')
            relative=source.relative_to(root).as_posix();sha=ocr.file_fingerprint(source)
            registry=dict(empty_source_registry(),sources={relative:dict(create_source_lifecycle(sha),sourceSha256=sha,format='pdf')})
            state=root/'.editorlm/state/source-registry.json';state.parent.mkdir(parents=True);state.write_text(json.dumps(registry))
            prepared=root/'.editorlm/prepared.png'
            with Image.new('RGB',(85,110),'white') as image:image.save(prepared)
            raw,layout=synthetic_azure_page();layout['preparedImagePath']=prepared.relative_to(root).as_posix()
            with patch.object(ocr.azure_ocr,'prepare',return_value={1:(raw,layout)}), \
                    patch.object(ocr,'save_pdf_page',side_effect=AssertionError('Prepared image must not render again')), \
                    patch.object(Image.Image,'save',side_effect=AssertionError('Prepared image must not encode again')):
                ocr.process_ocr(root,relative,source,registry)
            manifest=json.loads((root/registry['sources'][relative]['lastProcessed']['ocrManifestPath']).read_text())
            published=manifest['pages'][0]
            self.assertEqual((root/published['imagePath']).read_bytes(),prepared.read_bytes())
            self.assertEqual(published['rotationApplied'],0)
            self.assertIn('Original machine transcription',(root/published['rawTextPath']).read_text())

    def test_deferred_geometry_has_normalized_crops_without_false_alignment(self):
        from ocr_review_evidence import prepare_recipe
        binding=dict(sourceId=uid(),versionId='v1',sourceSha256='a'*64)
        for angle,expected in [(0,(.1,.2,.3,.4)),(-90,(.6,.1,.8,.3)),(-180,(.7,.6,.9,.8)),(-270,(.2,.7,.4,.9))]:
            raw=dict(page(),width=10,height=20,angle=angle,
                words=[dict(content='number',confidence=.2,polygon=[1,4,3,4,3,8,1,8])])
            layout=reconstruct(raw)
            recipe=prepare_recipe(layout,binding,1,dict(width=100,height=200,basis='pdf-crop-intrinsic-rotation'))
            region=layout['lowConfidenceRegions'][0]
            self.assertEqual(region['polygon'],raw['words'][0]['polygon'])
            for key,value in zip(('left','top','right','bottom'),expected):self.assertAlmostEqual(region['crop'][key],value)
            self.assertEqual(region['coordinateSpace'],'review_page_normalized')
            self.assertEqual(recipe['rotationApplied'],(-angle)%360)
        layout=reconstruct(raw)
        prepare_recipe(layout,binding,1,dict(width=200,height=100,basis='pdf-crop-intrinsic-rotation'))
        self.assertNotIn('crop',layout['lowConfidenceRegions'][0])
        self.assertIn('layout-image-alignment-review',layout['reviewReasons'])

    def test_text_first_vector_pdf_publishes_and_reuses_without_review_images(self):
        from pdf_targeted_review_test import fixture,synthetic_azure_page
        from source_state import create_source_lifecycle,empty_source_registry
        from pypdf import PdfWriter,PdfReader
        spec=importlib.util.spec_from_file_location('ocr_lazy',ROOT/'resources/project-shell/tools/ocr-source.py')
        ocr=importlib.util.module_from_spec(spec);spec.loader.exec_module(ocr)
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);(root/'sources').mkdir()
            source=fixture(root/'sources',b'1 0 0 rg 10 10 20 80 re f',crop=(0,0,600,800))
            writer=PdfWriter(clone_from=source)
            native=fixture(root,b'BT /F1 12 Tf 40 100 Td (Native text must remain unchanged and has enough usable characters.) Tj ET',crop=(0,0,600,800))
            writer.add_page(PdfReader(native).pages[0]);writer.write(source);writer.close()
            before=source.read_bytes();relative=source.relative_to(root).as_posix();sha=ocr.file_fingerprint(source)
            registry=dict(empty_source_registry(),sources={relative:dict(create_source_lifecycle(sha),sourceSha256=sha,format='pdf')})
            state=root/'.editorlm/state/source-registry.json';state.parent.mkdir(parents=True);state.write_text(json.dumps(registry))
            raw,layout=synthetic_azure_page();layout['width']=6;layout['height']=8
            with patch.object(ocr.azure_ocr,'prepare',return_value={1:(raw,layout)}) as prepare, patch.object(ocr,'save_pdf_page',side_effect=AssertionError('No review rasterization')):
                ocr.process_ocr(root,relative,source,registry)
            self.assertEqual(prepare.call_args.args[3],{1})
            manifest=json.loads((root/registry['sources'][relative]['lastProcessed']['ocrManifestPath']).read_text())
            self.assertEqual([p['mode'] for p in manifest['pages']],['ocr','selectable'])
            entry=manifest['pages'][0]
            self.assertNotIn('imagePath',entry);self.assertEqual(entry['reviewImage']['kind'],'source-page')
            self.assertFalse(list((root/'.editorlm/processed').rglob('*.png')))
            queue=json.loads((root/registry['sources'][relative]['lastProcessed']['ocrManifestPath']).with_name('review-queue.json').read_text())
            self.assertEqual(queue['items'][0]['viewRequest']['source_sha256'],sha)
            with patch.object(ocr.azure_ocr,'prepare',side_effect=AssertionError('No repeat provider preparation')),patch.object(ocr,'save_pdf_page',side_effect=AssertionError('No missing-image recovery')):
                ocr.process_ocr(root,relative,source,registry)
            again=json.loads((root/registry['sources'][relative]['lastProcessed']['ocrManifestPath']).read_text())
            self.assertEqual(again,manifest)
            self.assertEqual(again['pages'][0],entry)
            self.assertEqual(source.read_bytes(),before)
            # A review decision changes the publication, then a repeated
            # preparation must preserve that exact new review revision too.
            current_path=root/registry['sources'][relative]['lastProcessed']['ocrManifestPath']
            correction=dict(sourceBinding=manifest['sourceBinding'],itemId='page-0001',status='confirmed',textOrigin='original_verified')
            current_path.with_name('corrections.jsonl').write_text(json.dumps(correction)+'\n')
            ocr.complete_review(root,relative,source,registry)
            reviewed=current_path.read_bytes()
            with patch.object(ocr.azure_ocr,'prepare',side_effect=AssertionError('No repeat OCR')),patch.object(ocr,'save_pdf_page',side_effect=AssertionError('No rerender')):
                ocr.process_ocr(root,relative,source,registry)
            self.assertEqual(current_path.read_bytes(),reviewed)
            self.assertEqual(root/registry['sources'][relative]['lastProcessed']['ocrManifestPath'],current_path)
            # Vector paths and no extractable text must survive direct upload.
            writer=PdfWriter()
            with patch('image_rendering.render_pdf_page',side_effect=AssertionError('Vector PDF must stay direct')):
                azure_ocr.append_pdf_page(writer,PdfReader(source),1,source,root)
            payload=root/'payload.pdf';writer.write(payload);writer.close()
            self.assertEqual(PdfReader(payload).pages[0].extract_text(),'')
            self.assertIn(b're f',PdfReader(payload).pages[0].get_contents().get_data())

    def test_pdf_reuses_png_compression_without_changing_any_pixel(self):
        from PIL import Image
        from pypdf import PdfWriter,PdfReader
        from pypdf.generic import NameObject,NumberObject
        import random
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);source=root/'source.pdf';writer=PdfWriter()
            pg=writer.add_blank_page(width=50,height=50);pg.cropbox.upper_right=(45,45)
            writer.write(source);writer.close()
            # Mixed pixels exercise PNG adaptive filters and multiple IDAT chunks.
            data=random.Random(123).randbytes(240*350*3)
            with Image.frombytes('RGB',(240,350),data) as image, patch('image_rendering.render_pdf_page',return_value=image):
                output=PdfWriter();azure_ocr.append_pdf_page(output,PdfReader(source),1,source,root)
                target=root/'payload.pdf';output.write(target);output.close()
            pixels=PdfReader(target).pages[0]['/Resources']['/XObject']['/Scan']
            self.assertEqual(pixels.get_data(),data)

    def test_unsupported_image_dimensions_stop_before_upload(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as d, patch.dict(os.environ,EDITORLM_OCR_REQUEST_ID=uid()):
            root=Path(d);source=root/'tiny.png'
            with Image.new('RGB',(49,100)) as frame:
                frame.save(source)
                with self.assertRaisesRegex(ValueError,'image_dimensions_unsupported'):
                    azure_ocr.prepare(root,source,dict(sourceId=uid(),versionId='v1',sourceSha256=azure_ocr.digest(source)),{1},[frame])
            self.assertFalse((azure_ocr.job_root(root)/'request.json').exists())

    def test_payload_contains_only_selected_physical_pages_and_resumes(self):
        from pypdf import PdfWriter,PdfReader
        with tempfile.TemporaryDirectory() as d, patch.dict(os.environ,EDITORLM_OCR_REQUEST_ID=uid()):
            root=Path(d); original=root/'source.pdf'; writer=PdfWriter()
            for n in range(3): writer.add_blank_page(width=100+n,height=200)
            writer.write(original);writer.close()
            binding=dict(sourceId=uid(),versionId='v1',sourceSha256=azure_ocr.digest(original))
            with self.assertRaises(azure_ocr.AzureOcrPending): azure_ocr.prepare(root,original,binding,{3})
            folder=azure_ocr.job_root(root); descriptor=json.loads((folder/'request.json').read_text())
            payload=folder/descriptor['batches'][0]['payload']; reader=PdfReader(payload)
            self.assertEqual(len(reader.pages),1);self.assertEqual(reader.pages[0].mediabox.width,102)
            saved=payload.read_bytes();azure_ocr.write_json(folder/'batch-0000.result.json',result())
            acknowledge_fixture(folder)
            self.assertEqual(set(azure_ocr.prepare(root,original,binding,{3})),{3})
            self.assertEqual(payload.read_bytes(),saved)
            with self.assertRaisesRegex(ValueError,'mismatch'): azure_ocr.prepare(root,original,binding,{1})

    def test_explicit_restart_supersedes_completed_batches_once_and_recovers_unacknowledged_work(self):
        from PIL import Image
        for phase in ('acknowledged', 'saved', 'running', 'submitting'):
            with self.subTest(phase=phase), tempfile.TemporaryDirectory() as d, patch.dict(os.environ, EDITORLM_OCR_REQUEST_ID=uid()):
                root = Path(d)
                source = root / 'sample.png'
                with Image.new('RGB', (100, 100), 'white') as frame:
                    frame.save(source)
                    binding = dict(sourceId=uid(), versionId='v1', sourceSha256=azure_ocr.digest(source))
                    def submit(restart=None):
                        with self.assertRaises(azure_ocr.AzureOcrPending):
                            azure_ocr.prepare(root, source, binding, {1}, [frame], restart=restart)
                        return azure_ocr.job_root(root)
                    first = submit()
                    azure_ocr.write_json(first / 'batch-0000.result.json', result())
                    prior = acknowledge_fixture(first)
                    azure_ocr.write_json(first / 'batch-0000.job.json', dict(prior, phase=phase))
                    os.environ['EDITORLM_OCR_REQUEST_ID'] = uid()
                    second = submit('c' * 64)
                    if phase != 'acknowledged':
                        self.assertEqual(json.loads((second / 'batch-0000.job.json').read_bytes())['id'], prior['id'])
                        continue
                    self.assertFalse((second / 'batch-0000.job.json').exists())
                    self.assertFalse((second / 'batch-0000.result.json').exists())
                    self.assertEqual(json.loads((second / 'request.json').read_bytes())['documentRestart'], 'c' * 64)
                    azure_ocr.write_json(second / 'batch-0000.result.json', result())
                    current = acknowledge_fixture(second)
                    os.utime(first / 'request.json', (1000000000, 1000000000))
                    os.environ['EDITORLM_OCR_REQUEST_ID'] = uid()
                    retry = submit('c' * 64)
                    self.assertEqual(json.loads((retry / 'batch-0000.job.json').read_bytes())['id'], current['id'])
                    self.assertEqual(json.loads((first / 'batch-0000.job.json').read_bytes())['id'], prior['id'])

    def test_retry_requires_a_matching_ack_before_reading_copied_or_changed_text(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as d, patch.dict(os.environ,EDITORLM_OCR_REQUEST_ID=uid()):
            root=Path(d)
            source=root/'work.png'
            with Image.new('RGB',(100,100),'white') as frame:
                frame.save(source)
                binding=dict(sourceId=uid(),versionId='v1',sourceSha256=azure_ocr.digest(source))
                def prepare(): return azure_ocr.prepare(root,source,binding,{1},[frame])
                with self.assertRaises(azure_ocr.AzureOcrPending): prepare()
                initial=azure_ocr.job_root(root)
                azure_ocr.write_json(initial/'batch-0000.result.json',result())
                with self.assertRaises(azure_ocr.AzureOcrPending): prepare()
                job=acknowledge_fixture(initial)
                azure_ocr.write_json(initial/'batch-0000.job.json',dict(job,phase='saved'))
                os.environ['EDITORLM_OCR_REQUEST_ID']=uid()
                with self.assertRaises(azure_ocr.AzureOcrPending): prepare()
                dest=azure_ocr.job_root(root)
                self.assertNotEqual(initial,dest)
                self.assertEqual(json.loads((dest/'batch-0000.job.json').read_bytes())['id'],job['id'])
                with self.assertRaises(azure_ocr.AzureOcrPending): prepare()
                azure_ocr.write_json(dest/'batch-0000.job.json',job)
                self.assertEqual(set(prepare()),{1})
                changed=result()
                changed['analyzeResult']['pages'][0]['lines'][0]['content']='changed after validation'
                azure_ocr.write_json(dest/'batch-0000.result.json',changed)
                with self.assertRaises(azure_ocr.AzureOcrPending): prepare()
                self.assertEqual(azure_ocr.digest(initial/'batch-0000.result.json'),job['resultSha256'])

    def test_explicit_retry_retains_unfinished_provider_identity(self):
        from pypdf import PdfWriter
        with tempfile.TemporaryDirectory() as d, patch.dict(os.environ,EDITORLM_OCR_REQUEST_ID=uid()):
            root=Path(d);original=root/'source.pdf';writer=PdfWriter();writer.add_blank_page(width=100,height=100);writer.write(original);writer.close()
            binding=dict(sourceId=uid(),versionId='v1',sourceSha256=azure_ocr.digest(original))
            with self.assertRaises(azure_ocr.AzureOcrPending): azure_ocr.prepare(root,original,binding,{1})
            folder=azure_ocr.job_root(root);job=dict(id=uid(),phase='submitting',failures=8,retryAt=0)
            azure_ocr.write_json(folder/'batch-0000.job.json',job)
            os.environ['EDITORLM_OCR_REQUEST_ID']=uid()
            with self.assertRaises(azure_ocr.AzureOcrPending): azure_ocr.prepare(root,original,binding,{1})
            self.assertEqual(json.loads((azure_ocr.job_root(root)/'batch-0000.job.json').read_text()),job)

    def test_restart_deduplicates_and_acknowledgement_settles_once(self):
        with tempfile.TemporaryDirectory() as d:
            provider,policy=Provider(),Policy();db=Path(d)/'jobs.sqlite';job=uid();data=b'synthetic';sha=hashlib.sha256(data).hexdigest()
            service=Service(db,provider,policy);service.submit(policy.owner,job,data,sha,1,'application/pdf')
            service=Service(db,provider,policy)
            response=service.submit(policy.owner,job,data,sha,1,'application/pdf')
            self.assertEqual(provider.calls,1)
            for _ in range(2): service.acknowledge(policy.owner,job,response['resultSha256'])
            self.assertEqual(policy.captured,{job:1})
            self.assertEqual(service.poll(policy.owner,job),dict(status='acknowledged'))
            self.assertNotIn(b'Synthetic evidence',db.read_bytes())
            with self.assertRaises(Fault): service.poll(uid(),job)

    def test_historical_tsv_and_verified_correction_survive_provider_change(self):
        from pdf_targeted_review_test import reviewed_ocr_fixture
        with reviewed_ocr_fixture() as (root,source,relative,registry,ocr,renderer,recognizer):
            processed=registry['sources'][relative]['lastProcessed']; path=root/processed['ocrManifestPath']
            before=(root/processed['parsedTextPath']).read_bytes();manifest=json.loads(path.read_text())
            old=manifest['pages'][0];tsv=(root/old['rawTextPath']).with_suffix('.tsv');tsv.write_text('historical fixture')
            old['rawTsvPath']=tsv.relative_to(root).as_posix();old['artifactHashes']['rawTsvPath']=azure_ocr.digest(tsv)
            for field in ('provider','rawAzurePath','rawLayoutPath'): old.pop(field,None)
            manifest.update(processorVersion=9,engineVersion='Tesseract historical',ocrRuntimeSignature='historical')
            path.write_text(json.dumps(manifest))
            words=[dict(text='word',confidence=69) for _ in range(30)]
            with patch.object(ocr,'parse_tsv',return_value=words), patch.object(ocr.azure_ocr,'prepare',side_effect=AssertionError('Historical evidence must not be resubmitted')):
                ocr.process_ocr(root,relative,source,registry)
            current=registry['sources'][relative]['lastProcessed']
            self.assertEqual((root/current['parsedTextPath']).read_bytes(),before)
            self.assertEqual(current['ocrReviewPendingCount'],0)
            self.assertEqual(recognizer.call_count,1)

    def test_rate_limit_retries_only_a_definitively_rejected_post(self):
        with tempfile.TemporaryDirectory() as d:
            provider,policy=Provider(),Policy();provider.error=Fault('azure_ocr_unavailable',429,20)
            now=[1000];service=Service(Path(d)/'j.sqlite',provider,policy,clock=lambda:now[0]);job=uid();data=b'x';sha=hashlib.sha256(data).hexdigest()
            with self.assertRaises(Fault): service.submit(policy.owner,job,data,sha,1,'application/pdf')
            first=service.owned(policy.owner,job)['attempt_id']
            with self.assertRaises(Fault):service.submit(policy.owner,job,data,sha,1,'application/pdf')
            self.assertEqual(provider.calls,1);now[0]+=20
            provider.error=None;service.submit(policy.owner,job,data,sha,1,'application/pdf')
            self.assertEqual(provider.calls,2);self.assertEqual(len(policy.reserved),1)
            self.assertNotEqual(service.owned(policy.owner,job)['attempt_id'],first)

    def test_payload_header_cannot_understate_billable_pages(self):
        from pypdf import PdfWriter
        from app import validate_payload
        stream=io.BytesIO();writer=PdfWriter()
        for _ in range(2): writer.add_blank_page(width=100,height=100)
        writer.write(stream);writer.close()
        with self.assertRaises(Fault): validate_payload(stream.getvalue(),'application/pdf',1)

    def test_provider_redirect_is_rejected_without_following_or_logging_body(self):
        from azure import Azure
        class Response:
            status=302
            def read(self,*_): return b'private provider message'
        class Connection:
            calls=[]
            def __init__(self,host,**_): self.calls.append(host)
            def request(self,*_,**__): pass
            def getresponse(self): return Response()
            def close(self): pass
        transport=Azure('https://synthetic.cognitiveservices.azure.com',lambda:{'Authorization':'Bearer synthetic'},connection=Connection)
        with self.assertRaisesRegex(Fault,'^azure_ocr_unavailable$'): transport.submit(b'x','application/pdf')
        self.assertEqual(Connection.calls,['synthetic.cognitiveservices.azure.com'])

    def test_ambiguous_submission_cannot_reissue_post_after_restart(self):
        with tempfile.TemporaryDirectory() as d:
            provider,policy=Provider(),Policy();provider.error=TimeoutError();db=Path(d)/'jobs.sqlite';job=uid();data=b'x'
            for _ in range(2):
                with self.assertRaisesRegex(Fault,'submission_unknown'):
                    Service(db,provider,policy).submit(policy.owner,job,data,hashlib.sha256(data).hexdigest(),1,'application/pdf')
            self.assertEqual(provider.calls,1);self.assertFalse(policy.captured)

    def test_explicit_retry_after_pre_reservation_denial_rechecks_capacity_and_current_consent(self):
        with tempfile.TemporaryDirectory() as d:
            provider,policy=Provider(),Policy()
            service=Service(Path(d)/'jobs.sqlite', provider, policy, concurrency=1)
            job, busy = uid(), uid()
            data=b'synthetic'
            def submit(key=job):
                return service.submit(policy.owner,key,data,hashlib.sha256(data).hexdigest(),1,'application/pdf')
            policy.denied=True
            for _ in range(2):
                with self.assertRaisesRegex(Fault,'consent_required'):
                    submit()
            self.assertEqual(provider.calls,0)
            policy.denied=False
            submit(busy)
            with self.assertRaises(Fault) as limited:
                submit()
            self.assertEqual(limited.exception.status,429)
            self.assertEqual(service.owned(policy.owner,job)['state'],'failed')
            self.assertEqual(provider.calls,1)
            with self.assertRaisesRegex(Fault,'consent_required'):
                service.poll(policy.owner,job)
            response=service.poll(policy.owner,busy)
            service.acknowledge(policy.owner,busy,response['resultSha256'])
            self.assertEqual(submit(),{'status':'running'})
            submit()
            self.assertEqual(provider.calls,2)
            self.assertEqual(policy.reserved,{busy:1,job:1})

    def test_denial_after_reservation_cannot_issue_a_new_attempt(self):
        with tempfile.TemporaryDirectory() as d:
            provider,policy=Provider(),Policy()
            service=Service(Path(d)/'jobs.sqlite',provider,policy)
            job, data=uid(), b'synthetic'
            def submit():
                return service.submit(policy.owner,job,data,hashlib.sha256(data).hexdigest(),1,'application/pdf')
            with patch.object(policy, 'dispatch', side_effect=Fault('azure_ocr_allowance_required',402)):
                with self.assertRaisesRegex(Fault,'allowance_required'):
                    submit()
            row=service.owned(policy.owner,job)
            self.assertIsNotNone(row['attempt_id'])
            with self.assertRaisesRegex(Fault,'allowance_required'):
                submit()
            self.assertEqual(service.owned(policy.owner,job)['attempt_id'],row['attempt_id'])
            self.assertEqual(provider.calls,0)
            self.assertEqual(policy.released,{job})

    def test_denied_consent_prevents_reading_document_body(self):
        with tempfile.TemporaryDirectory() as d:
            policy=Policy();policy.denied=True;app=Application(Path(d)/'j.sqlite',Provider(),policy)
            class Unreadable:
                def read(self,*args): raise AssertionError('Document body was read before consent')
            statuses=[]
            body=app(dict(PATH_INFO='/v1/jobs/'+uid(),REQUEST_METHOD='PUT',HTTP_AUTHORIZATION='Bearer valid',
                          CONTENT_LENGTH='10',**{'wsgi.input':Unreadable()}),lambda status,headers:statuses.append(status))
            self.assertTrue(statuses[0].startswith('403'));self.assertIn(b'consent_required',body[0])

    def test_late_poll_cannot_resurrect_acknowledged_job(self):
        with tempfile.TemporaryDirectory() as d:
            provider,policy=Provider(),Policy();service=Service(Path(d)/'j.sqlite',provider,policy);job=uid();data=b'x'
            service.submit(policy.owner,job,data,hashlib.sha256(data).hexdigest(),1,'application/pdf')
            response=service.poll(policy.owner,job)
            def racing(_id): service.acknowledge(policy.owner,job,response['resultSha256']);return result()
            provider.poll=racing;service.poll(policy.owner,job)
            self.assertEqual(service.owned(policy.owner,job)['state'],'acknowledged')

    def test_lost_dispatch_reply_recovers_same_attempt_without_any_provider_post(self):
        class Lost(Policy):
            once=True
            def dispatch(self,*args,**kwargs):
                result=super().dispatch(*args,**kwargs)
                if self.once:self.once=False;raise Fault('azure_ocr_unavailable',503)
                return result
        with tempfile.TemporaryDirectory() as d:
            now=[1000];provider,policy=Provider(),Lost();path=Path(d)/'j.sqlite';job=uid();data=b'private synthetic'
            make=lambda:Service(path,provider,policy,clock=lambda:now[0])
            service=make();submit=lambda s:s.submit(policy.owner,job,data,hashlib.sha256(data).hexdigest(),1,'application/pdf')
            with self.assertRaises(Fault):submit(service)
            attempt=service.owned(policy.owner,job)['attempt_id']
            self.assertEqual(submit(make()),dict(status='running'));self.assertEqual(provider.calls,0)
            now[0]+=121
            with self.assertRaisesRegex(Fault,'submission_unknown'):submit(make())
            self.assertEqual(provider.calls,0);self.assertEqual(len(policy.attempts),1)
            self.assertEqual(service.owned(policy.owner,job)['attempt_id'],attempt)
            self.assertEqual(policy.states[job],'uncertain');self.assertNotIn(data,path.read_bytes())

    def test_lost_reserve_reply_reuses_the_same_hold_after_restart(self):
        class Lost(Policy):
            once=True
            def reserve(self,*args):
                result=super().reserve(*args)
                if self.once:self.once=False;raise Fault('azure_ocr_unavailable',503)
                return result
        with tempfile.TemporaryDirectory() as d:
            provider,policy=Provider(),Lost();path=Path(d)/'j.sqlite';job=uid();data=b'x';sha=hashlib.sha256(data).hexdigest()
            with self.assertRaises(Fault):Service(path,provider,policy).submit(policy.owner,job,data,sha,1,'application/pdf')
            Service(path,provider,policy).submit(policy.owner,job,data,sha,1,'application/pdf')
            self.assertEqual(provider.calls,1);self.assertEqual(policy.reserved,{job:1})

    def test_rejection_reply_loss_and_old_local_reply_cannot_reset_a_new_attempt(self):
        class Lost(Policy):
            once=True
            def reject(self,*args):
                result=super().reject(*args)
                if self.once:self.once=False;raise Fault('azure_ocr_unavailable',503)
                return result
        with tempfile.TemporaryDirectory() as d:
            now=[1000];provider,policy=Provider(),Lost();provider.error=Fault('azure_ocr_unavailable',429,20)
            path=Path(d)/'j.sqlite';job=uid();data=b'x';sha=hashlib.sha256(data).hexdigest()
            service=Service(path,provider,policy,clock=lambda:now[0])
            with self.assertRaises(Fault):service.submit(policy.owner,job,data,sha,1,'application/pdf')
            old=service.owned(policy.owner,job);self.assertEqual(old['state'],'rejected')
            now[0]+=20;provider.error=None
            service=Service(path,provider,policy,clock=lambda:now[0]);service.submit(policy.owner,job,data,sha,1,'application/pdf')
            fresh=service.owned(policy.owner,job);self.assertNotEqual(old['attempt_id'],fresh['attempt_id'])
            service.resume_rejection(old)
            self.assertEqual(service.owned(policy.owner,job)['attempt_id'],fresh['attempt_id'])
            self.assertEqual(service.owned(policy.owner,job)['state'],'running');self.assertEqual(provider.calls,2)

    def test_delivery_and_capture_reply_loss_retain_receipt_across_restart(self):
        class Lost(Policy):
            lose_delivery=True;lose_capture=True
            def delivery(self,*args):
                super().delivery(*args)
                if self.lose_delivery:self.lose_delivery=False;raise Fault('azure_ocr_unavailable',503)
            def capture(self,*args):
                super().capture(*args)
                if self.lose_capture:self.lose_capture=False;raise Fault('azure_ocr_unavailable',503)
        with tempfile.TemporaryDirectory() as d:
            provider,policy=Provider(),Lost();path=Path(d)/'j.sqlite';job=uid();data=b'x'
            service=Service(path,provider,policy);service.submit(policy.owner,job,data,hashlib.sha256(data).hexdigest(),1,'application/pdf')
            with self.assertRaises(Fault):service.poll(policy.owner,job)
            row=service.owned(policy.owner,job);self.assertEqual(row['state'],'delivering')
            with patch.object(provider,'poll',side_effect=Fault('azure_ocr_result_expired',404)):
                with self.assertRaises(Fault):service.poll(policy.owner,job)
            self.assertFalse(policy.released)
            service=Service(path,provider,policy);response=service.poll(policy.owner,job)
            self.assertEqual(response['resultSha256'],row['receipt'])
            with self.assertRaises(Fault):service.acknowledge(policy.owner,job,row['receipt'])
            self.assertEqual(service.owned(policy.owner,job)['state'],'delivered')
            service=Service(path,provider,policy);service.acknowledge(policy.owner,job,row['receipt'])
            self.assertEqual(provider.calls,1);self.assertEqual(policy.captured,{job:1})
            self.assertEqual(service.owned(policy.owner,job)['state'],'acknowledged')

    def test_changed_provider_result_cannot_replace_attested_digest(self):
        with tempfile.TemporaryDirectory() as d:
            provider,policy=Provider(),Policy();service=Service(Path(d)/'j.sqlite',provider,policy);job=uid();data=b'x'
            service.submit(policy.owner,job,data,hashlib.sha256(data).hexdigest(),1,'application/pdf')
            original=service.poll(policy.owner,job);provider.value=result();provider.value['analyzeResult']['pages'][0]['lines'][0]['content']='changed'
            with self.assertRaisesRegex(Fault,'response_invalid'):service.poll(policy.owner,job)
            self.assertEqual(service.owned(policy.owner,job)['receipt'],original['resultSha256']);self.assertFalse(policy.released)

    def test_provider_key_order_does_not_change_receipt_and_nonfinite_output_is_not_delivered(self):
        with tempfile.TemporaryDirectory() as d:
            provider,policy=Provider(),Policy();service=Service(Path(d)/'j.sqlite',provider,policy);job=uid();data=b'x'
            service.submit(policy.owner,job,data,hashlib.sha256(data).hexdigest(),1,'application/pdf')
            original=service.poll(policy.owner,job)
            provider.value=dict(reversed(list(provider.value.items())))
            provider.value['analyzeResult']=dict(reversed(list(provider.value['analyzeResult'].items())))
            self.assertEqual(service.poll(policy.owner,job)['resultSha256'],original['resultSha256'])
            second=uid();provider.value=result();provider.value['analyzeResult']['pages'][0]['angle']=float('nan')
            service.submit(policy.owner,second,data,hashlib.sha256(data).hexdigest(),1,'application/pdf')
            with self.assertRaisesRegex(Fault,'provider_failed'):service.poll(policy.owner,second)
            self.assertNotIn(second,policy.deliveries);self.assertIn(second,policy.released)

    def test_stale_authorization_reply_cannot_start_after_local_attempt_was_fenced(self):
        with tempfile.TemporaryDirectory() as d:
            provider,policy=Provider(),Policy();service=Service(Path(d)/'j.sqlite',provider,policy);job=uid();data=b'x'
            original=policy.dispatch
            def delayed(owner,key,attempt,**options):
                reply=original(owner,key,attempt,**options)
                if not options.get('uncertain'):
                    service.transition(service.owned(owner,key),('authorizing',),state='submission_unknown')
                return reply
            policy.dispatch=delayed
            with self.assertRaisesRegex(Fault,'submission_unknown'):
                service.submit(policy.owner,job,data,hashlib.sha256(data).hexdigest(),1,'application/pdf')
            self.assertEqual(provider.calls,0)

    def test_incompatible_existing_journal_is_preserved_without_conversion(self):
        with tempfile.TemporaryDirectory() as d:
            path=Path(d)/'j.sqlite'
            with sqlite3.connect(path) as db:db.execute('create table jobs(id text primary key, private_metadata text)')
            db.close()
            before=path.read_bytes()
            with self.assertRaisesRegex(ValueError,'journal_contract_mismatch'):Service(path,Provider(),Policy())
            self.assertEqual(path.read_bytes(),before)

if __name__=='__main__': unittest.main()
