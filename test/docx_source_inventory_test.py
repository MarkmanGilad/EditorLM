"""Inventory regression fixtures; no rendering or source-completion assertion."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile
from copy import deepcopy
from lxml import etree as XML
from docx.oxml.ns import qn
from docx_source_probe import build_fixture

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "resources/project-shell/tools"))
from docx_source import inventory_docx, NS


class InventoryTests(unittest.TestCase):
    def test_malformed_packages_are_rejected_without_rewriting_source(self):
        original = self.source.read_bytes()
        cases = ('not-zip', 'unsafe-path', 'invalid-xml', 'entity-declaration', 'missing-relationship')
        for case in cases:
            with self.subTest(case=case):
                self.source.write_bytes(original)
                if case == 'not-zip':
                    self.source.write_bytes(b'not an OOXML zip package')
                else:
                    def change(files):
                        if case == 'unsafe-path': files['../outside.xml'] = b'<outside/>'
                        elif case == 'invalid-xml': files['word/document.xml'] = b'<broken'
                        elif case == 'entity-declaration':
                            files['word/document.xml'] = b'<!DOCTYPE document [<!ENTITY x "hidden">]><document/>'
                        else:
                            rels = XML.fromstring(files['word/_rels/document.xml.rels'])
                            rels[0].set('Target', 'missing-part.xml')
                            files['word/_rels/document.xml.rels'] = XML.tostring(rels)
                    self.patch(change)
                invalid = self.source.read_bytes()
                with self.assertRaises((ValueError, zipfile.BadZipFile, XML.XMLSyntaxError)):
                    inventory_docx(self.source)
                self.assertEqual(self.source.read_bytes(), invalid)

    def test_unsupported_embedded_media_stays_a_render_candidate(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location('docx_extraction_test',
            Path(__file__).resolve().parents[1] / 'resources/project-shell/tools/extract-source.py')
        extractor = importlib.util.module_from_spec(spec); spec.loader.exec_module(extractor)
        before = inventory_docx(self.source)
        media = before['visuals'][0]['images'][0]['sourcePart']
        # Unsupported bytes must not be decoded, renamed as PNG or silently lost.
        self.patch(lambda files: files.__setitem__(media, b'UNSUPPORTED-MEDIA-FIXTURE'))
        original = self.source.read_bytes()
        metadata, assets = {}, {}
        text, entries = extractor.extract_docx(self.source, metadata, assets)
        ids = {v['elementId'] for v in before['visuals'] if any(i['sourcePart'] == media for i in v['images'])}
        occurrences = [(asset, item) for asset in metadata['visualAssets'] for item in asset['occurrences'] if item['elementId'] in ids]
        self.assertEqual(len(occurrences), 2)
        self.assertTrue(all(asset.get('renderOnly') for asset, item in occurrences))
        self.assertTrue(all('review' not in item for asset, item in occurrences))
        self.assertTrue(all(not asset.get('path') for asset, item in occurrences))
        self.assertIn('[visual:', text)
        self.assertEqual(self.source.read_bytes(), original)

    def test_ambiguous_alternate_fallback_is_rejected_without_changing_source(self):
        from docx_smartart_fixture import build_smartart_fixture
        self.source = build_smartart_fixture(Path(self.directory.name), with_fallback=True)
        def duplicate_fallback(files):
            root = XML.fromstring(files['word/document.xml'])
            alternate = next(root.iter('{' + NS['mc'] + '}AlternateContent'))
            alternate.append(deepcopy(alternate.find('{' + NS['mc'] + '}Fallback')))
            files['word/document.xml'] = XML.tostring(root)
        self.patch(duplicate_fallback)
        original = self.source.read_bytes()
        with self.assertRaisesRegex(ValueError, 'Ambiguous DOCX AlternateContent fallback'):
            inventory_docx(self.source)
        self.assertEqual(self.source.read_bytes(), original)

    def test_diagram_fallback_is_one_unresolved_group_with_original_text_locations(self):
        from docx_smartart_fixture import build_smartart_fixture
        self.source = build_smartart_fixture(Path(self.directory.name), with_fallback=True)
        result = inventory_docx(self.source)
        self.assertEqual(len(result['visuals']), 6)
        group = result['visuals'][-1]
        self.assertEqual(group['sourceLocation'], 'paragraph[12]/visual[1]')
        self.assertEqual(group['mappingStatus'], 'unresolved')
        self.assertFalse(group['embeddedImageReviewEligible'])
        self.assertFalse(any('diagrams/' in part for part in group['dependencies']))
        paragraphs = [p for p in result['paragraphs'] if p['visualParent'] == group['elementId']]
        self.assertEqual([p['text'] for p in paragraphs], ['FIRST NODE', 'SECOND NODE'])
        self.assertEqual(len({p['elementId'] for p in paragraphs}), 2)
        self.assertTrue(all('/Fallback[' in p['structuralPath'] for p in paragraphs))
        self.assertEqual(len(result['alternateChoices']), 1)

    def test_smartart_data_and_cached_drawing_keep_separate_labels_and_all_dependencies(self):
        from docx_smartart_fixture import build_smartart_fixture
        self.source = build_smartart_fixture(Path(self.directory.name))
        def diagram():
            return next(v for v in inventory_docx(self.source)['visuals'] if 'word/diagrams/data.xml' in v['dependencies'])
        visual = diagram()
        self.assertEqual(set(visual['dependencies']), {'word/diagrams/' + name + '.xml' for name in ('data', 'layout', 'style', 'colors', 'drawing')})
        self.assertEqual([label['text'] for label in visual['labels']], ['FIRST NODE', 'SECOND NODE', 'FIRST NODE', 'SECOND NODE'])
        self.assertEqual(len({label['elementId'] for label in visual['labels']}), 4)
        self.assertEqual({label['sourcePart'] for label in visual['labels']}, {'word/diagrams/data.xml', 'word/diagrams/drawing.xml'})
        self.assertEqual(visual['mappingStatus'], 'unresolved')
        self.assertFalse(visual['embeddedImageReviewEligible'])
        self.patch(lambda files: files.__setitem__('word/diagrams/drawing.xml', files['word/diagrams/drawing.xml'].replace(b'AFD9FF', b'FF0000')))
        changed = diagram()
        self.assertNotEqual(visual['candidateSha256'], changed['candidateSha256'])
        self.assertEqual(visual['labels'], changed['labels'])
        self.patch(lambda files: files.__setitem__('word/diagrams/layout.xml', files['word/diagrams/layout.xml'].replace(b'type="lin"', b'type="composite"')))
        self.assertNotEqual(changed['candidateSha256'], diagram()['candidateSha256'])

    def test_smartart_labels_do_not_merge_inactive_alternate_branches(self):
        def change(files):
            root = XML.fromstring(files['word/document.xml'])
            data = next(root.iter(qn('a:graphicData')))
            for child in list(data): data.remove(child)
            diagram = 'http://schemas.openxmlformats.org/drawingml/2006/diagram'
            data.set('uri', diagram)
            XML.SubElement(data, '{' + diagram + '}relIds', {qn('r:dm'): 'test-diagram'})
            files['word/document.xml'] = XML.tostring(root)
            rels = XML.fromstring(files['word/_rels/document.xml.rels'])
            XML.SubElement(rels, '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',
                           Id='test-diagram', Type=NS['r'] + '/diagramData', Target='diagramData.xml')
            files['word/_rels/document.xml.rels'] = XML.tostring(rels)
            files['word/diagramData.xml'] = ('''<dgm:dataModel xmlns:dgm="%s" xmlns:a="%s" xmlns:mc="%s">
              <dgm:ptLst><dgm:pt modelId="node"><dgm:t><a:p><mc:AlternateContent>
                <mc:Choice Requires="unsupported"><a:r><a:t>INACTIVE LABEL</a:t></a:r></mc:Choice>
                <mc:Fallback><a:r><a:t>CURRENT FALLBACK LABEL</a:t></a:r></mc:Fallback>
              </mc:AlternateContent></a:p></dgm:t></dgm:pt></dgm:ptLst>
            </dgm:dataModel>''' % (diagram, NS['a'], NS['mc'])).encode()
        self.patch(change)
        result = inventory_docx(self.source)
        visual = next(v for v in result['visuals'] if 'word/diagramData.xml' in v['dependencies'])
        self.assertEqual([label['text'] for label in visual['labels']], ['CURRENT FALLBACK LABEL'])
        self.assertEqual(visual['mappingStatus'], 'unresolved')
        self.assertTrue(any(c['sourcePart'] == 'word/diagramData.xml' for c in result['alternateChoices']))
        def remove_fallback(files):
            root = XML.fromstring(files['word/diagramData.xml'])
            fallback = next(root.iter('{' + NS['mc'] + '}Fallback'))
            fallback.getparent().remove(fallback)
            files['word/diagramData.xml'] = XML.tostring(root)
        self.patch(remove_fallback)
        result = inventory_docx(self.source)
        visual = next(v for v in result['visuals'] if 'word/diagramData.xml' in v['dependencies'])
        self.assertEqual(visual['labels'], [])
        self.assertTrue(any(g['sourcePart'] == 'word/diagramData.xml' and g['reason'] == 'alternate_content_without_supported_fallback' for g in result['gaps']))

    def test_chart_workbook_is_bound_to_the_visual_occurrence(self):
        from docx_source_probe import build_chart_fixture
        from io import BytesIO
        from openpyxl import load_workbook
        self.source = build_chart_fixture(Path(self.directory.name))
        result = inventory_docx(self.source)
        chart = next(v for v in result['visuals'] if 'word/charts/chart1.xml' in v['dependencies'])
        workbook = 'word/embeddings/Microsoft_Excel_Sheet1.xlsx'
        self.assertIn(workbook, chart['dependencies'])
        self.assertFalse(chart['embeddedImageReviewEligible'])
        self.assertEqual(chart['mappingStatus'], 'unresolved')
        self.assertEqual([label['text'] for label in chart['labels']],
                         ['CONTROLLED CHART', 'Observed values', 'Alpha', 'Beta', '12', '7'])
        def change(files):
            book = load_workbook(BytesIO(files[workbook]))
            book.active['B2'] = 99
            output = BytesIO(); book.save(output); book.close()
            files[workbook] = output.getvalue()
        self.patch(change)
        revised = next(v for v in inventory_docx(self.source)['visuals'] if 'word/charts/chart1.xml' in v['dependencies'])
        self.assertNotEqual(revised['candidateSha256'], chart['candidateSha256'])
        # Cached labels alone cannot prove the embedded workbook agrees.
        self.assertEqual(revised['labels'], chart['labels'])

    def test_unknown_word_blocks_are_explicit_gaps_without_losing_descendant_text(self):
        def change(files):
            root = XML.fromstring(files['word/document.xml'])
            body = root.find(qn('w:body'))
            block = XML.SubElement(body, qn('w:futureContent'))
            paragraph = XML.SubElement(block, qn('w:p'))
            run = XML.SubElement(paragraph, qn('w:r'))
            XML.SubElement(run, qn('w:t')).text = 'RECOVERABLE UNKNOWN BLOCK'
            XML.SubElement(body, qn('w:futureEmptyObject'))
            files['word/document.xml'] = XML.tostring(root)
        self.patch(change)
        original = self.source.read_bytes()
        result = inventory_docx(self.source)
        self.assertIn('RECOVERABLE UNKNOWN BLOCK', '\n'.join(p['text'] for p in result['paragraphs']))
        gaps = {g['reason']: g for g in result['gaps']}
        for name in ('futureContent', 'futureEmptyObject'):
            gap = gaps['uninterpreted_word_component:' + name]
            self.assertEqual(gap['sourcePart'], 'word/document.xml')
            self.assertIn(name, gap['structuralPath'])
        self.assertEqual(self.source.read_bytes(), original)

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(); self.addCleanup(self.directory.cleanup)
        self.source = build_fixture(Path(self.directory.name))

    def patch(self, function):
        with zipfile.ZipFile(self.source) as archive:
            files = {n: archive.read(n) for n in archive.namelist()}
        function(files)
        with zipfile.ZipFile(self.source, "w") as archive:
            for name, data in files.items(): archive.writestr(name, data)

    def test_revision_properties_and_comments_do_not_become_current_body(self):
        from document_renderer_test import WriterTests
        self.source = WriterTests().revision_fixture(Path(self.directory.name))
        before = self.source.read_bytes(); result = inventory_docx(self.source)
        text = '\n'.join(p['text'] for p in result['paragraphs'])
        self.assertIn('CURRENT VIEW: CURRENT TEXT LOCKED DATE MOVED TEXT COMMENT ANCHOR', text)
        for value in ('REMOVED TEXT', 'OLD LOCATION', 'COMMENT MUST NOT BE BODY'): self.assertNotIn(value, text)
        self.assertEqual(len(result['sections']), 1)
        self.assertTrue(any(e['reason'] == 'previous_revision_properties' for e in result['excluded']))
        self.assertTrue(any(g['reason'] == 'comments_render_view_requires_verification' for g in result['gaps']))
        self.assertEqual(self.source.read_bytes(), before)

    def test_section_header_footer_inheritance_and_inactive_variants(self):
        from docx import Document
        from docx.enum.section import WD_SECTION
        from docx.shared import Inches
        document = Document(self.source)
        first = document.sections[0]
        first.header.paragraphs[0].add_run().add_picture(str(Path(self.directory.name) / 'A-SHARED.png'), width=Inches(1))
        first.even_page_header.paragraphs[0].text = 'EVEN VARIANT'
        second = document.add_section(WD_SECTION.NEW_PAGE)
        second.different_first_page_header_footer = True
        second.first_page_header.is_linked_to_previous = False
        second.first_page_header.paragraphs[0].text = 'FIRST VARIANT'
        document.add_paragraph('SECOND SECTION')
        third = document.add_section(WD_SECTION.NEW_PAGE)
        third.different_first_page_header_footer = False
        third.header.is_linked_to_previous = False
        third.header.paragraphs[0].text = 'THIRD HEADER'
        document.add_paragraph('THIRD SECTION'); document.save(self.source)
        before = self.source.read_bytes(); result = inventory_docx(self.source)
        paragraphs = result['paragraphs']
        for text, count in [('HEADER EVIDENCE', 2), ('FOOTER EVIDENCE', 3), ('FIRST VARIANT', 1), ('THIRD HEADER', 1), ('EVEN VARIANT', 0)]:
            matches = [p for p in paragraphs if p['text'] == text]
            self.assertEqual(len(matches), count, text)
            self.assertEqual(len({p['elementId'] for p in matches}), count)
        self.assertEqual(len(result['sections']), 3)
        inherited = next(v for v in result['sections'][1]['variants'] if v['kind'] == 'header' and v['type'] == 'default')
        self.assertTrue(inherited['inherited']); self.assertTrue(inherited['eligible'])
        header_visuals = [v for v in result['visuals'] if v['sourcePart'].startswith('word/header')]
        self.assertEqual(len(header_visuals), 2)
        self.assertEqual(len({v['elementId'] for v in header_visuals}), 2)
        self.assertEqual(len({v['images'][0]['sha256'] for v in header_visuals}), 1)
        self.assertTrue(all('/section[' in v['story'] for v in header_visuals))
        self.assertTrue(any(e['reason'] == 'inactive_header_footer_variant' for e in result['excluded']))
        self.assertEqual(self.source.read_bytes(), before)
        # The same inherited even variant becomes eligible in every section.
        def enable_even(files):
            root = XML.fromstring(files['word/settings.xml'])
            XML.SubElement(root, qn('w:evenAndOddHeaders'))
            files['word/settings.xml'] = XML.tostring(root)
        self.patch(enable_even)
        result = inventory_docx(self.source)
        self.assertEqual(sum(p['text'] == 'EVEN VARIANT' for p in result['paragraphs']), 3)
        from visual_source_contract import valid_docx_inventory
        self.assertTrue(valid_docx_inventory(result, result['sourceSha256']))

    def test_run_characters_and_unknown_word_content_are_not_silently_lost(self):
        def change(files):
            root = XML.fromstring(files['word/document.xml'])
            paragraph = root.find(qn('w:body')).find(qn('w:p'))
            for child in list(paragraph): paragraph.remove(child)
            run = XML.SubElement(paragraph, qn('w:r'))
            for kind, value in [('t', 'LEFT'), ('cr', None), ('t', 'RIGHT'),
                                ('noBreakHyphen', None), ('t', 'JOIN'),
                                ('softHyphen', None), ('t', 'END')]:
                XML.SubElement(run, qn('w:' + kind)).text = value
            unknown = XML.SubElement(run, qn('w:futureContent'))
            XML.SubElement(unknown, qn('w:t')).text = 'KNOWN CHILD'
            files['word/document.xml'] = XML.tostring(root)
        self.patch(change)
        before = self.source.read_bytes()
        result = inventory_docx(self.source)
        paragraph = next(p for p in result['paragraphs'] if p['story'] == 'body')
        self.assertEqual(paragraph['text'], 'LEFT\nRIGHT\u2011JOIN\u00adENDKNOWN CHILD')
        gaps = [g for g in result['gaps'] if g['reason'] == 'uninterpreted_run_component:futureContent']
        self.assertEqual(len(gaps), 1)
        self.assertEqual(gaps[0]['sourcePart'], 'word/document.xml')
        self.assertIn('/futureContent[1]', gaps[0]['structuralPath'])
        import runpy
        extractor = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools/extract-source.py'))['extract_docx']
        metadata = {}
        text, entries = extractor(self.source, metadata)
        self.assertIn('LEFT\nRIGHT\u2011JOIN\u00adENDKNOWN CHILD', text)
        entry = next(e for e in entries if e['elementId'] == paragraph['elementId'])
        self.assertEqual(entry['sourceLocation'], paragraph['sourceLocation'])
        self.assertEqual(metadata['docxInventory']['gaps'], result['gaps'])
        self.assertEqual(self.source.read_bytes(), before)

    def test_nested_field_instruction_results_are_excluded_from_canonical_text(self):
        def change(files):
            root = XML.fromstring(files['word/document.xml']); body = root.find(qn('w:body'))
            block = XML.fromstring(('''<w:p xmlns:w="%s"><w:r>
              <w:fldChar w:fldCharType="begin"/><w:instrText>IF </w:instrText>
              <w:fldChar w:fldCharType="begin"/><w:instrText>REF code</w:instrText><w:fldChar w:fldCharType="separate"/>
              <w:t>HIDDEN INSTRUCTION VALUE</w:t><w:fldChar w:fldCharType="end"/>
              </w:r></w:p>''' % NS['w']).encode())
            result = XML.fromstring(('''<w:p xmlns:w="%s"><w:r><w:fldChar w:fldCharType="separate"/>
              <w:t>VISIBLE RESULT</w:t><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t> AFTER FIELD</w:t></w:r></w:p>''' % NS['w']).encode())
            # A picture used in the outer instruction is not a displayed occurrence.
            block.append(deepcopy(next(root.iter(qn('w:drawing')))))
            simple = XML.SubElement(block, qn('w:fldSimple')); simple.set(qn('w:instr'), 'REF code')
            XML.SubElement(XML.SubElement(simple, qn('w:r')), qn('w:t')).text = 'HIDDEN SIMPLE RESULT'
            reference = XML.SubElement(XML.SubElement(block, qn('w:r')), qn('w:footnoteReference'))
            reference.set(qn('w:id'), '999')
            body.insert(0, block); body.insert(1, result)
            files['word/document.xml'] = XML.tostring(root)
        self.patch(change); before = self.source.read_bytes()
        result = inventory_docx(self.source)
        text = '\n'.join(p['text'] for p in result['paragraphs'])
        self.assertNotIn('HIDDEN INSTRUCTION VALUE', text)
        self.assertNotIn('HIDDEN SIMPLE RESULT', text)
        self.assertIn('VISIBLE RESULT AFTER FIELD', text)
        self.assertEqual(len(result['visuals']), 5)
        self.assertTrue(any(e['reason'] == 'field_instruction_content' for e in result['excluded']))
        self.assertTrue(any(g['reason'].startswith('unsupported_semantic_component:') for g in result['gaps']))
        self.assertFalse(any(g['reason'] == 'missing_or_ambiguous_note_relationship' for g in result['gaps']))
        import runpy
        extractor = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools/extract-source.py'))['extract_docx']
        canonical, entries = extractor(self.source)
        self.assertNotIn('HIDDEN INSTRUCTION VALUE', canonical)
        self.assertIn('VISIBLE RESULT AFTER FIELD', canonical)
        self.assertTrue(any(e['sourceLocation'] == 'paragraph[2]' for e in entries))
        self.assertEqual(self.source.read_bytes(), before)

    def test_unclosed_textbox_field_does_not_suppress_the_outer_story(self):
        def change(files):
            root = XML.fromstring(files['word/document.xml'])
            box = next(root.iter(qn('w:txbxContent')))
            run = XML.SubElement(next(box.iter(qn('w:p'))), qn('w:r'))
            marker = XML.SubElement(run, qn('w:fldChar')); marker.set(qn('w:fldCharType'), 'begin')
            XML.SubElement(run, qn('w:instrText')).text = 'REF unfinished'
            XML.SubElement(run, qn('w:t')).text = 'HIDDEN TEXTBOX CODE'
            files['word/document.xml'] = XML.tostring(root)
        self.patch(change); before = self.source.read_bytes(); result = inventory_docx(self.source)
        text = '\n'.join(p['text'] for p in result['paragraphs'])
        self.assertNotIn('HIDDEN TEXTBOX CODE', text)
        for expected in ('VML GROUP EVIDENCE', 'AFTER GROUP', 'HEADER EVIDENCE', 'FOOTER EVIDENCE'):
            self.assertIn(expected, text)
        self.assertTrue(any(g['reason'] == 'invalid_field_structure' and 'txbxContent' in g.get('structuralPath', '') for g in result['gaps']))
        self.assertEqual(self.source.read_bytes(), before)

    def test_inventory_retains_omitted_text_and_distinct_occurrences(self):
        before = self.source.read_bytes(); result = inventory_docx(self.source)
        self.assertTrue(result["scanComplete"])
        text = "\n".join(p["text"] for p in result["paragraphs"])
        for value in ("HEADER EVIDENCE", "FOOTER EVIDENCE", "VML GROUP EVIDENCE", "TABLE EVIDENCE"):
            self.assertIn(value, text)
        visuals = result["visuals"]
        self.assertEqual(len(visuals), 5)
        self.assertEqual(sum(len(v["images"]) for v in visuals), 4)
        self.assertEqual(len({v["elementId"] for v in visuals}), 5)
        shared = [v for v in visuals if "/p[3]/" in v["structuralPath"] or "/p[7]/" in v["structuralPath"]]
        self.assertEqual(len(shared), 2)
        self.assertEqual(shared[0]["images"][0]["sha256"], shared[1]["images"][0]["sha256"])
        self.assertNotEqual(shared[0]["elementId"], shared[1]["elementId"])
        self.assertTrue(all(v["mappingStatus"] == "unresolved" for v in visuals))
        box = next(p for p in result["paragraphs"] if p["text"] == "VML GROUP EVIDENCE")
        self.assertIsNotNone(box["visualParent"])
        self.assertEqual(self.source.read_bytes(), before)
        self.assertEqual(inventory_docx(self.source), result)
        json.dumps(result)

    def test_direct_image_review_excludes_layout_transforms_and_unknown_effects(self):
        baseline = inventory_docx(self.source)
        self.assertEqual([v['embeddedImageReviewEligible'] for v in baseline['visuals']], [True, False, True, True, False])
        original = self.source.read_bytes()
        for feature in ('crop', 'rotation', 'flip', 'effect', 'extension', 'shape', 'offset', 'hidden', 'bw'):
            with self.subTest(feature=feature):
                self.source.write_bytes(original)
                def change(files):
                    root = XML.fromstring(files['word/document.xml'])
                    drawing = next(root.iter(qn('w:drawing')))
                    if feature == 'crop': XML.SubElement(next(drawing.iter(qn('pic:blipFill'))), qn('a:srcRect'), l='1000')
                    elif feature in ('rotation', 'flip'):
                        next(drawing.iter(qn('a:xfrm'))).set('rot' if feature == 'rotation' else 'flipH', '60000' if feature == 'rotation' else '1')
                    elif feature == 'shape': next(drawing.iter(qn('a:prstGeom'))).set('prst', 'ellipse')
                    elif feature == 'offset': next(drawing.iter(qn('a:off'))).set('x', '40000')
                    elif feature == 'hidden': next(drawing.iter(qn('wp:docPr'))).set('hidden', '1')
                    elif feature == 'bw': next(drawing.iter(qn('pic:spPr'))).set('bwMode', 'gray')
                    else: XML.SubElement(next(drawing.iter(qn('pic:spPr'))), qn('a:effectLst' if feature == 'effect' else 'a:extLst'))
                    files['word/document.xml'] = XML.tostring(root)
                self.patch(change)
                self.assertFalse(inventory_docx(self.source)['visuals'][0]['embeddedImageReviewEligible'])

    def test_logical_locations_preserve_empty_paragraphs_and_nested_physical_cells(self):
        def change(files):
            root = XML.fromstring(files['word/document.xml'])
            table = next(root.iter(qn('w:tbl')))
            cells = table.findall('.//' + qn('w:tc'))
            first = cells[0]
            properties = first.find(qn('w:tcPr'))
            XML.SubElement(properties, qn('w:gridSpan')).set(qn('w:val'), '2')
            nested = XML.SubElement(first, qn('w:tbl'))
            row = XML.SubElement(nested, qn('w:tr'))
            cell = XML.SubElement(row, qn('w:tc'))
            paragraph = XML.SubElement(cell, qn('w:p')); run = XML.SubElement(paragraph, qn('w:r'))
            XML.SubElement(run, qn('w:t')).text = 'NESTED CELL'
            files['word/document.xml'] = XML.tostring(root)
        self.patch(change); result = inventory_docx(self.source)
        paragraphs = result['paragraphs']
        self.assertTrue(any(p['sourceLocation'] == 'paragraph[2]' and p['text'] == '' for p in paragraphs))
        nested = next(p for p in paragraphs if p['text'] == 'NESTED CELL')
        self.assertEqual(nested['sourceLocation'], 'table[1]/row[1]/cell[1]/table[1]/row[1]/cell[1]/paragraph[1]')
        self.assertEqual(sum(p['text'] == 'TABLE EVIDENCE' for p in paragraphs), 1)
        self.assertTrue(any(c['sourceLocation'] == 'table[1]/row[1]/cell[1]' and 'gridSpan' in c['propertiesXml'] for c in result['tableCells']))
        self.assertTrue(any(c['sourceLocation'].endswith('/table[1]/row[1]/cell[1]') and c['propertiesXml'] is None for c in result['tableCells']))
        for visual in result['visuals']:
            self.assertIn('/visual[', visual['sourceLocation'])
        box = next(p for p in paragraphs if p['text'] == 'VML GROUP EVIDENCE')
        self.assertIn('/visual[1]/textbox[1]/paragraph[1]', box['sourceLocation'])
        self.assertEqual(len({p['sourceLocation'] for p in paragraphs}), len(paragraphs))

    def test_unknown_parts_and_orphan_media_remain_distinct_from_evidence(self):
        def change(files):
            files['word/media/orphan.png'] = files[next(p for p in files if p.startswith('word/media/'))]
            files['word/unknown.bin'] = b'UNINTERPRETED PAYLOAD'
            root = XML.fromstring(files['word/document.xml']); body = root.find(qn('w:body'))
            unknown = XML.Element('{urn:fixture:unknown}block')
            paragraph = XML.SubElement(unknown, qn('w:p')); run = XML.SubElement(paragraph, qn('w:r'))
            XML.SubElement(run, qn('w:t')).text = 'EXTENSION TEXT'
            body.insert(0, unknown)
            props = next(root.iter(qn('wp:docPr'))); props.set('descr', 'ALT METADATA ONLY')
            files['word/document.xml'] = XML.tostring(root)
        self.patch(change); before = self.source.read_bytes(); result = inventory_docx(self.source)
        parts = {p['sourcePart']: p for p in result['packageParts']}
        with zipfile.ZipFile(self.source) as package:
            self.assertEqual(set(parts), set(package.namelist()))
        self.assertEqual(parts['word/media/orphan.png']['status'], 'media_without_selected_occurrence')
        self.assertEqual(parts['word/unknown.bin']['status'], 'uninterpreted_part')
        self.assertTrue(any(g['reason'] == 'uninterpreted_package_part' and g['sourcePart'] == 'word/unknown.bin' for g in result['gaps']))
        self.assertTrue(any(g['reason'] == 'uninterpreted_component_namespace' for g in result['gaps']))
        self.assertEqual(len(result['visuals']), 5)
        text = '\n'.join(p['text'] for p in result['paragraphs'])
        self.assertIn('EXTENSION TEXT', text); self.assertNotIn('ALT METADATA ONLY', text)
        self.assertTrue(any(m['attributes'].get('descr') == 'ALT METADATA ONLY' for v in result['visuals'] for m in v['metadata']))
        self.assertTrue(any(g['tag'].endswith('}anchor') for v in result['visuals'] for g in v['geometry']))
        self.assertEqual(self.source.read_bytes(), before)

    def test_extraction_publishes_shared_images_and_occurrence_markers(self):
        import runpy
        import hashlib
        extractor = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools/extract-source.py'))['extract_docx']
        from visual_source_contract import valid_visual_map
        metadata, files = {}, {}
        original = self.source.read_bytes()
        text, entries = extractor(self.source, metadata, files)
        assets = metadata['visualAssets']
        self.assertEqual(len(assets), 4)
        self.assertEqual(len(files), 3)
        self.assertEqual(text.count('[image: images/'), 4)
        self.assertEqual(text.count('[visual: asset-'), 1)
        shared = next(a for a in assets if len(a['occurrences']) == 2)
        self.assertNotEqual(shared['occurrences'][0]['elementId'], shared['occurrences'][1]['elementId'])
        self.assertEqual(len([e for e in entries if e['kind'] == 'visual-marker']), 5)
        for asset in assets:
            if 'path' in asset:
                self.assertEqual(hashlib.sha256(files[asset['path']]).hexdigest(), asset['sha256'])
        self.assertTrue(valid_visual_map({**metadata, 'format': 'docx', 'entries': entries}))
        self.assertEqual(self.source.read_bytes(), original)

    def test_media_dependency_changes_candidate_hash(self):
        old = inventory_docx(self.source)
        media = old["visuals"][0]["images"][0]["sourcePart"]
        self.patch(lambda files: files.__setitem__(media, files[media] + b'changed'))
        new = inventory_docx(self.source)
        self.assertEqual(old["visuals"][0]["elementId"], new["visuals"][0]["elementId"])
        self.assertNotEqual(old["visuals"][0]["candidateSha256"], new["visuals"][0]["candidateSha256"])

    def test_alternate_fallback_is_counted_once_and_revisions_remain_gaps(self):
        def change(files):
            root = XML.fromstring(files['word/document.xml']); body = root.find(qn('w:body'))
            block = XML.fromstring(('''<w:p xmlns:w="%s" xmlns:mc="%s"><mc:AlternateContent>
            <mc:Choice Requires="unsupported"><w:r><w:t>CHOICE OMITTED</w:t></w:r></mc:Choice>
            <mc:Fallback><w:r><w:t>FALLBACK TEXT</w:t></w:r></mc:Fallback></mc:AlternateContent>
            <w:del><w:r><w:delText>DELETED TEXT</w:delText></w:r></w:del>
            <w:ins><w:r><w:t>INSERTED TEXT</w:t></w:r></w:ins></w:p>''' % (NS['w'], NS['mc'])).encode())
            body.insert(0, block); files['word/document.xml'] = XML.tostring(root)
        self.patch(change); result = inventory_docx(self.source)
        text = '\n'.join(p['text'] for p in result['paragraphs'])
        self.assertEqual(text.count('FALLBACK TEXT'), 1)
        self.assertIn('INSERTED TEXT', text)
        self.assertNotIn('CHOICE OMITTED', text); self.assertNotIn('DELETED TEXT', text)
        self.assertTrue(any(g['reason'] == 'revision_render_view_requires_verification' for g in result['gaps']))

    def test_chart_and_smartart_labels_remain_attached_to_visual_occurrences(self):
        def change(files):
            root = XML.fromstring(files['word/document.xml']); body = root.find(qn('w:body'))
            original = next(root.iter(qn('w:drawing')))
            relationships = XML.fromstring(files['word/_rels/document.xml.rels'])
            for index, (kind, namespace, element) in enumerate([
                ('chart', 'http://schemas.openxmlformats.org/drawingml/2006/chart', 'chart'),
                ('diagramData', 'http://schemas.openxmlformats.org/drawingml/2006/diagram', 'relIds')], 100):
                drawing = deepcopy(original); data = next(drawing.iter(qn('a:graphicData')))
                for child in list(data): data.remove(child)
                data.set('uri', namespace)
                reference = XML.SubElement(data, '{' + namespace + '}' + element)
                reference.set(qn('r:id') if kind == 'chart' else qn('r:dm'), 'fixture-' + kind)
                props = next(drawing.iter(qn('wp:docPr'))); props.set('id', str(index)); props.set('name', kind)
                paragraph = XML.Element(qn('w:p')); run = XML.SubElement(paragraph, qn('w:r')); run.append(drawing)
                body.insert(0, paragraph)
                XML.SubElement(relationships, '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',
                    Id='fixture-' + kind, Target=kind + '.xml', Type=NS['r'] + '/' + kind)
            files['word/document.xml'] = XML.tostring(root)
            files['word/_rels/document.xml.rels'] = XML.tostring(relationships)
            files['word/chart.xml'] = ('<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="%s"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Chart title</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:val><c:numLit><c:pt idx="0"><c:v>12</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>' % NS['a']).encode()
            files['word/diagramData.xml'] = ('<d:dataModel xmlns:d="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="%s"><d:ptLst><d:pt modelId="1"><d:t><a:p><a:r><a:t>Node label</a:t></a:r></a:p></d:t></d:pt></d:ptLst></d:dataModel>' % NS['a']).encode()
        self.patch(change); result = inventory_docx(self.source)
        labels = [label for visual in result['visuals'] for label in visual['labels']]
        self.assertEqual({label['text'] for label in labels}, {'Chart title', '12', 'Node label'})
        visual_ids = {v['elementId'] for v in result['visuals']}
        self.assertTrue(all(label['visualParent'] in visual_ids for label in labels))
        self.assertTrue(all(label['sourcePart'] in ('word/chart.xml', 'word/diagramData.xml') for label in labels))
        self.assertFalse(any('Chart title' in p['text'] or 'Node label' in p['text'] for p in result['paragraphs']))
        chart = next(v for v in result['visuals'] if 'word/chart.xml' in v['dependencies'])
        self.assertEqual(chart['mappingStatus'], 'unresolved')
        self.patch(lambda files: files.__setitem__('word/chart.xml', files['word/chart.xml'].replace(b'>12<', b'>13<')))
        newer = next(v for v in inventory_docx(self.source)['visuals'] if 'word/chart.xml' in v['dependencies'])
        self.assertNotEqual(chart['candidateSha256'], newer['candidateSha256'])
        def repeat_chart(files):
            root = XML.fromstring(files['word/document.xml']); body = root.find(qn('w:body'))
            original = next(p for p in body if any(n.tag == '{http://schemas.openxmlformats.org/drawingml/2006/chart}chart' for n in p.iter()))
            body.insert(0, deepcopy(original)); files['word/document.xml'] = XML.tostring(root)
        self.patch(repeat_chart)
        chart_labels = [label for visual in inventory_docx(self.source)['visuals'] for label in visual['labels'] if label['sourcePart'] == 'word/chart.xml']
        self.assertEqual(len(chart_labels), 4)
        self.assertEqual(len({label['elementId'] for label in chart_labels}), 4)

    def test_nested_alternate_content_excludes_inactive_image_dependencies(self):
        def change(files):
            root = XML.fromstring(files['word/document.xml'])
            drawing = next(root.iter(qn('w:drawing')))
            data = next(drawing.iter(qn('a:graphicData')))
            original = list(data)[0]; data.remove(original)
            alternate = XML.SubElement(data, '{' + NS['mc'] + '}AlternateContent')
            choice = XML.SubElement(alternate, '{' + NS['mc'] + '}Choice', Requires='unsupported')
            inactive = deepcopy(original)
            next(inactive.iter(qn('a:blip'))).set(qn('r:embed'), 'missing-inactive-image')
            choice.append(inactive)
            fallback = XML.SubElement(alternate, '{' + NS['mc'] + '}Fallback'); fallback.append(original)
            files['word/document.xml'] = XML.tostring(root)
        self.patch(change); result = inventory_docx(self.source)
        visual = result['visuals'][0]
        self.assertEqual(len(visual['images']), 1)
        self.assertNotIn('missing:missing-inactive-image', visual['dependencies'])
        self.assertFalse(any(g['reason'] in ('unavailable_image_relationship', 'unavailable_visual_dependency') for g in result['gaps']))
        self.assertEqual(len(result['alternateChoices']), 1)

    def test_external_visual_dependency_remains_an_explicit_gap(self):
        def change(files):
            root = XML.fromstring(files['word/document.xml'])
            blip = next(root.iter(qn('a:blip')))
            blip.attrib.pop(qn('r:embed')); blip.set(qn('r:link'), 'external-image')
            files['word/document.xml'] = XML.tostring(root)
            relationships = XML.fromstring(files['word/_rels/document.xml.rels'])
            XML.SubElement(relationships, '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',
                Id='external-image', Target='https://invalid.example/image.png', TargetMode='External', Type=NS['r'] + '/image')
            files['word/_rels/document.xml.rels'] = XML.tostring(relationships)
        self.patch(change); before = self.source.read_bytes(); result = inventory_docx(self.source)
        self.assertEqual(result['visuals'][0]['images'], [])
        self.assertEqual(result['visuals'][0]['dependencies']['external:https://invalid.example/image.png'], 'unresolved')
        self.assertTrue(any(g['reason'] == 'unavailable_visual_dependency' for g in result['gaps']))
        self.assertEqual(self.source.read_bytes(), before)

    def test_referenced_notes_and_shared_headers_keep_occurrence_identity(self):
        def change(files):
            root = XML.fromstring(files['word/document.xml']); body = root.find(qn('w:body'))
            block = XML.fromstring(('''<w:p xmlns:w="%s"><w:r><w:footnoteReference w:id="2"/></w:r>
              <w:r><w:footnoteReference w:id="2"/></w:r><w:r><w:endnoteReference w:id="4"/></w:r>
              <w:r><w:commentReference w:id="5"/></w:r>
              <w:del><w:r><w:endnoteReference w:id="3"/></w:r></w:del></w:p>''' % NS['w']).encode())
            body.insert(0, block)
            header = next(root.iter(qn('w:headerReference')))
            properties = XML.Element(qn('w:pPr')); block.insert(0, properties)
            section = XML.SubElement(properties, qn('w:sectPr'))
            section.append(XML.fromstring(XML.tostring(header)))
            files['word/document.xml'] = XML.tostring(root)
            relationships = XML.fromstring(files['word/_rels/document.xml.rels'])
            content_types = XML.fromstring(files['[Content_Types].xml'])
            for kind, identifiers in [('footnote', [('2', 'FOOTNOTE CONTENT'), ('9', 'UNREFERENCED NOTE')]),
                                      ('endnote', [('4', 'ENDNOTE CONTENT'), ('3', 'DELETED REFERENCE NOTE')]),
                                      ('comment', [('5', 'COMMENT TEXT')])]:
                part = 'word/' + kind + 's.xml'
                notes = XML.Element(qn('w:' + kind + 's'), nsmap={'w': NS['w']})
                for identity, text in identifiers:
                    note = XML.SubElement(notes, qn('w:' + kind)); note.set(qn('w:id'), identity)
                    paragraph = XML.SubElement(note, qn('w:p')); run = XML.SubElement(paragraph, qn('w:r'))
                    XML.SubElement(run, qn('w:t')).text = text
                files[part] = XML.tostring(notes)
                XML.SubElement(relationships, '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship',
                    Id='fixture-' + kind, Target=kind + 's.xml', Type=NS['r'] + '/' + kind + 's')
                XML.SubElement(content_types, '{http://schemas.openxmlformats.org/package/2006/content-types}Override',
                    PartName='/' + part, ContentType='application/vnd.openxmlformats-officedocument.wordprocessingml.' + kind + 's+xml')
            files['word/_rels/document.xml.rels'] = XML.tostring(relationships)
            files['[Content_Types].xml'] = XML.tostring(content_types)
        self.patch(change); before = self.source.read_bytes(); result = inventory_docx(self.source)
        paragraphs = result['paragraphs']; text = '\n'.join(p['text'] for p in paragraphs)
        for value, count in [('FOOTNOTE CONTENT', 2), ('ENDNOTE CONTENT', 1), ('HEADER EVIDENCE', 2)]:
            occurrences = [p for p in paragraphs if p['text'] == value]
            self.assertEqual(len(occurrences), count)
            self.assertEqual(len({p['elementId'] for p in occurrences}), count)
        for excluded in ['UNREFERENCED NOTE', 'DELETED REFERENCE NOTE', 'COMMENT TEXT']:
            self.assertNotIn(excluded, text)
        self.assertTrue(any(p['sourcePart'] == 'word/footnotes.xml' and 'footnote[2]' in p['story'] for p in paragraphs))
        self.assertTrue(any(g['reason'] == 'comments_render_view_requires_verification' for g in result['gaps']))
        self.assertFalse(any(g['reason'] == 'shared_story_occurrences_not_yet_expanded' for g in result['gaps']))
        self.assertEqual(self.source.read_bytes(), before)


if __name__ == '__main__': unittest.main()
