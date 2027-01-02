"""Publication checks for ruled, borderless and ambiguous PDF tables."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from pdf_text_extraction_test import (PdfTextExtractor, digital_pdf, direct, local_project,
                                      ocr, read_pdf, saved)
import pdf_tables
from pdf_text import _logical, _reading_issue


def table_pdf(path, *, issue='', rotate=False, rtl=True):
    """Two real pages in opposing stream orders, one letter at a time on page two."""
    def paint(commands, draw, separate):
        def edge(x1, y1, x2, y2):
            if issue != 'unruled':
                commands.append(f'{x1} {y1} m {x2} {y2} l S')

        for y in [720, 680, 640, 600, 560]:
            edge(40, y, 520 if y != 680 else 360, y)
        for x in [40, 200, 360, 520]:
            edge(x, 720 if x != 200 else 680, x, 560)
        if not rtl:
            commands.clear()
            for y in [680, 640, 600, 560]:
                edge(40, y, 520, y)
            for x in [40, 200, 360, 520]:
                edge(x, 680, x, 560)
        items = []
        def center(text, x, y):
            items.append((text, x - len(text)*3, y))
        if rtl:
            center('משקל'[::-1], 200, 695)
            center('אזור'[::-1], 440, 675)
            center('מזרח'[::-1], 280, 654)
            center(('מזרח' if issue == 'duplicate' else 'מערב')[::-1], 120, 654)
            for n, label in enumerate(['בוקר', 'ערב']):
                if not (issue == 'missing-label' and n):
                    center(label[::-1], 440, 615-40*n)
        else:
            for h, x in zip(('city', 'east', 'west'), (120, 280, 440)):
                center(h, x, 655)
            center('first', 120, 615)
            center('second', 120, 575)
        center('19%' if issue != 'unit' else '19% kg', 280, 615)
        center('-12.5', 280, 575)
        center('33.15', 200 if issue == 'crossing' else (120 if rtl else 440), 615)
        center('7.62', 120 if rtl else 440, 575)
        for args in reversed(items) if separate else items:
            draw(*args)
    digital_pdf(path, rotated=rotate, paint=paint)


def values(lines, method):
    def text(cell):
        line = lines[cell['line']-1].encode('utf-16-le')
        start = 2*(cell['startColumn']-1)
        return line[start:start+2*cell['length']].decode('utf-16-le')
    out = []
    for table in method.get('tables', []):
        cells = table['cells']
        for cell in cells:
            if cell['role'] == 'value':
                out.append((text(cell), [text(cells[i]) for i in cell['headers']],
                            text(cells[cell['rowHeader']]) if 'rowHeader' in cell else None, cell.get('unit')))
    return out


class PdfTableTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)/'table.pdf'

    def test_both_publications_use_local_header_references_and_current_line_offsets(self):
        for automatic in (False, True):
            with self.subTest(automatic=automatic), tempfile.TemporaryDirectory() as folder:
                root = Path(folder).resolve()
                original, rel, registry, state = local_project(root, factory=table_pdf)
                before = original.read_bytes()
                if automatic:
                    with patch.object(ocr.azure_ocr, 'prepare', side_effect=AssertionError('No cloud OCR')):
                        ocr.process_ocr(root, rel, original, registry)
                else:
                    with patch.object(sys, 'argv', ['extract-source.py', '--project-root', folder, '--source', rel]):
                        direct.main()
                registry = ocr.read_registry(state)
                record = registry['sources'][rel]
                text, mapping = saved(root, record)
                self.assertEqual(original.read_bytes(), before)
                self.assertEqual(len(mapping['entries']), 2)
                for n, entry in enumerate(mapping['entries'], 1):
                    self.assertEqual(entry['pageNumber'], n)
                    self.assertEqual(entry['sourceLocation'], f'page[{n}]')
                    lines = text.splitlines()[entry['parsedTextLineStart']-1:entry['parsedTextLineEnd']]
                    method = entry['pdfTextExtraction']
                    self.assertTrue(len(lines) > 1 if automatic else len(lines) == 1)
                    self.assertNotIn('warnings', method)
                    self.assertEqual(method['tables'][0]['direction'], 'rtl')
                    self.assertEqual(values(lines, method), [
                        ('19%', ['משקל', 'מזרח'], 'בוקר', '%'), ('33.15', ['משקל', 'מערב'], 'בוקר', None),
                        ('-12.5', ['משקל', 'מזרח'], 'ערב', None), ('7.62', ['משקל', 'מערב'], 'ערב', None)])
                # Reopening a saved publication must not re-infer its tables.
                if automatic:
                    with patch.object(PdfTextExtractor, 'page', side_effect=AssertionError('Re-extraction')):
                        ocr.process_ocr(root, rel, original, registry, selected_languages='eng')
                    self.assertEqual(saved(root, record)[0], text)

    def test_mirrored_latin_unit_and_spaced_signs(self):
        for visual, expected in [(')kg(', '(kg)'), ('(kg)', '(kg)'), (']mg[', '[mg]'), ('x)kg(y', 'x)kg(y')]:
            self.assertEqual(_logical(visual), expected)
        for value in ['%19', '19−', '12/ 01/2025', '12 . 01 . 2025', '2 0 2 6']:
            self.assertEqual(_reading_issue(value), 'number_order_uncertain')
        for value in ['19%', '-12.5', '12/01/2025', 'לא חל שינוי', '4+5']:
            self.assertIsNone(_reading_issue(value))
        self.assertEqual(_reading_issue('ללא'), 'detached_negation')
        self.assertEqual(_reading_issue('%'), 'detached_unit')

    def test_ltr_and_rotated_axes(self):
        for rtl, rotated in [(False, False), (True, True), (False, True)]:
            with self.subTest(rtl=rtl, rotated=rotated):
                table_pdf(self.path, rtl=rtl, rotate=rotated)
                with PdfTextExtractor(read_pdf(self.path)[0]) as reader:
                    for n in (1, 2):
                        text, method = reader.page(n)
                        self.assertNotIn('warnings', method)
                        links = values(text.splitlines(), method)
                        self.assertEqual(len(links), 4)
                        self.assertEqual(links[0][1][-1], 'מזרח' if rtl else 'east')
                        self.assertEqual(links[-1][2], 'ערב' if rtl else 'second')

    def test_ambiguous_cells_keep_words_without_claiming_headers(self):
        for issue, reason in [('duplicate', 'table_column_uncertain'), ('missing-label', 'table_row_uncertain'),
                              ('unit', 'table_unit_uncertain'), ('crossing', 'table_column_uncertain')]:
            with self.subTest(issue=issue):
                table_pdf(self.path, issue=issue)
                with PdfTextExtractor(read_pdf(self.path)[0]) as reader:
                    text, method = reader.page(1)
                    self.assertIn('19%', text)
                    self.assertIn(reason, [w['reason'] for w in method['warnings']])
                    for table in method['tables']:
                        for cell in table['cells']:
                            if cell.get('reason'):
                                self.assertNotIn('headers', cell)
                                self.assertNotIn('rowHeader', cell)
                    if issue == 'crossing':
                        self.assertIn('33.15', text)
                        self.assertFalse(any('33' in hit[0] or '.15' in hit[0] for hit in values(text.splitlines(), method)))
                    if issue == 'duplicate':
                        self.assertEqual(values(text.splitlines(), method), [])

    def test_borderless_repeated_columns_and_geometry_budget(self):
        table_pdf(self.path, rtl=False, issue='unruled')
        with PdfTextExtractor(read_pdf(self.path)[0]) as reader:
            text, method = reader.page(1)
            self.assertEqual(method['tables'][0]['structure'], 'alignment')
            self.assertEqual(len(values(text.splitlines(), method)), 4)
        for rtl in (True, False):
            table_pdf(self.path, rtl=rtl)
            with patch.object(pdf_tables, '_MAX_SEGMENTS', 2):
                with PdfTextExtractor(read_pdf(self.path)[0]) as reader:
                    text, method = reader.page(1)
                    self.assertIn('19%', text)
                    self.assertNotIn('tables', method)
                    self.assertIn('table_geometry_unavailable', [w['reason'] for w in method['warnings']])

    def test_unit_column_row_span_wrapping_and_changed_heading(self):
        def paint(commands, draw, separate):
            for x in (40, 180, 320, 460):
                commands.append(f'{x} 510 m {x} 710 l S')
            for y in (710, 670, 630, 590, 550, 510):
                commands.append(f'{180 if y == 630 else 40} {y} m 460 {y} l S')
            for x, heading in zip((70, 210, 350), ('place', 'mass', 'unit')):
                draw(heading, x, 686)
            # One two-line label spans both data rows.
            draw('north', 70, 644)
            draw('shore', 70, 625)
            draw('15.6', 210, 645)
            draw('kg', 350, 645)
            draw('12.3', 210, 605)
            draw('kg', 350, 605)
            for x, heading in zip((70, 210, 350), ('time', 'price', 'currency')):
                draw(heading, x, 565)
            draw('late', 70, 525)
            draw('20', 210, 525)
            draw('usd', 350, 525)
        digital_pdf(self.path, paint=paint)
        with PdfTextExtractor(read_pdf(self.path)[0]) as reader:
            for n in (1, 2):
                text, method = reader.page(n)
                self.assertEqual(values(text.splitlines(), method), [
                    ('15.6', ['mass'], 'north shore', 'kg'), ('12.3', ['mass'], 'north shore', 'kg')])
                self.assertIn('20', text)
                self.assertIn('table_header_changed', {w['reason'] for w in method['warnings']})

    def _grid(self, rows, alphabet=None):
        """Physical left-to-right cells, including a second page with separate glyphs."""
        def paint(commands, draw, separate):
            width = len(rows[0])
            for c in range(width + 1):
                x = 40 + 170*c
                commands.append(f'{x} {710-45*len(rows)} m {x} 710 l S')
            for r in range(len(rows)+1):
                y = 710-45*r
                commands.append(f'40 {y} m {40+170*width} {y} l S')
            for r, row in enumerate(rows):
                for c, word in enumerate(row):
                    draw(word, 57+170*c, 685-45*r)
        digital_pdf(self.path, paint=paint, alphabet=alphabet)
        with PdfTextExtractor(read_pdf(self.path)[0]) as reader:
            for n in (1, 2):
                text, meta = reader.page(n)
                yield meta, values(text.splitlines(), meta)

    def test_arabic_french_and_spanish_unit_columns_preserve_exact_literals(self):
        for rows, direction, header, first, second in [
            ([('الوحدة'[::-1], 'القيمة'[::-1], 'البيان'[::-1]), ('kg', '١٢٫٥', 'صباح'[::-1]),
              ('٪', '٧٠', 'مساء'[::-1])], 'rtl', 'القيمة', 'صباح', 'مساء'),
            ([('période', 'quantité', 'unité'), ('matin', '١٢٫٥', 'kg'), ('soir', '٧٠', '٪')],
             'ltr', 'quantité', 'matin', 'soir'),
            ([('período', 'cantidad', 'unidad'), ('mañana', '١٢٫٥', 'kg'), ('tarde', '٧٠', '٪')],
             'ltr', 'cantidad', 'mañana', 'tarde'),
        ]:
            alphabet = ''.join(dict.fromkeys(c for row in rows for word in row for c in word if not c.isascii()))
            with self.subTest(heading=header):
                for meta, found in self._grid(rows, alphabet):
                    self.assertEqual(meta['tables'][0]['direction'], direction)
                    self.assertEqual(found, [('١٢٫٥', [header], first, 'kg'), ('٧٠', [header], second, '٪')])

    def test_trailing_notes_cannot_turn_identifier_codes_into_percentages(self):
        # A Hebrew code is on the right, its explanation on the left. An
        # English table with the same two columns has the opposite order.
        for rows, direction, header in (
                ([('הסבר'[::-1], 'תאור'[::-1], 'קוד'[::-1]),
                  ('5% ' + 'הנחה'[::-1], 'דוח'[::-1], '216'),
                  ('10% ' + 'הנחה'[::-1], 'מס'[::-1], '217')], 'rtl', 'קוד'),
                ([('code', 'notes'), ('216', 'discount 5%'), ('217', 'limit 8 kg')], 'ltr', 'code')):
            for meta, found in self._grid(rows):
                self.assertEqual(meta['tables'][0]['direction'], direction)
                codes = [v for v in found if v[1] == [header]]
                self.assertEqual(codes, [('216', [header], None, None), ('217', [header], None, None)])

    def test_thresholds_in_label_or_heading_are_not_units_of_the_result(self):
        rows = [('group', 'count at 5%', 'mass (kg)'),
                ('over 80%', '41', '26'), ('up to 20 kg', '52', '32')]
        for _, found in self._grid(rows):
            self.assertEqual(found, [('41', ['count at 5%'], 'over 80%', None),
                                     ('26', ['mass (kg)'], 'over 80%', 'kg'),
                                     ('52', ['count at 5%'], 'up to 20 kg', None),
                                     ('32', ['mass (kg)'], 'up to 20 kg', 'kg')])

    def test_explicit_row_unit_and_scaled_currencies_keep_the_printed_scale(self):
        rows = [('metric', 'north', 'south'),
                ('weight (kg)', '12', '13'), ('cost (million usd)', '21', '22')]
        for _, found in self._grid(rows):
            self.assertEqual([v[3] for v in found], ['kg', 'kg', 'million usd', 'million usd'])
        for label, unit in [('מחזור במיליוני ₪', 'מיליוני ₪'), ('רווח (אלפי ש"ח)', 'אלפי ש"ח'),
                            ('הכנסות במיליארדי שקלים', 'מיליארדי שקלים'), ('באלפים', 'אלפים')]:
            cell = pdf_tables._Cell(0, 0, 1, 1)
            cell.text = label
            self.assertEqual(list(pdf_tables._unit([cell], heading=True).values()), [unit])

    def test_rtl_heading_with_detached_measurement_keeps_the_original_tokens(self):
        for source, expected in [('₪ יתרה באלפי', 'יתרה באלפי ₪'),
                                 ('₪ מחיר במיליוני', 'מחיר במיליוני ₪'),
                                 ('(kg) משקל', 'משקל (kg)'),
                                 ('₪ מחיר', '₪ מחיר'), ('(5%) סף', '(5%) סף'),
                                 ('(kg) מדד 8', '(kg) מדד 8'), ('(abc) סף', '(abc) סף')]:
            self.assertEqual(pdf_tables._heading_text(source), expected)
            self.assertEqual(pdf_tables._heading_text(expected), expected)
        rows = [('משקל'[::-1] + ' (kg)', 'קבוצה'[::-1]), ('32', 'קטנה'[::-1]), ('23', 'גדולה'[::-1])]
        for _, found in self._grid(rows):
            self.assertEqual([v[1] for v in found if v[0].isdigit()], [['משקל (kg)'], ['משקל (kg)']])

    def test_numbered_rtl_labels_take_precedence_over_trailing_comment_fields(self):
        rows = [('הערות'[::-1], 'משקל'[::-1], 'מדד'[::-1]),
                ('הסבר'[::-1], '5%', 'מבוא'[::-1] + ' .1'),
                ('הרחבה'[::-1], '15%', 'סיכום'[::-1] + ' .2')]
        for meta, found in self._grid(rows):
            self.assertEqual(meta['tables'][0]['direction'], 'rtl')
            weights = [v for v in found if v[1] == ['משקל']]
            self.assertEqual([(v[0], v[2], v[3]) for v in weights],
                             [('5%', '1. מבוא', '%'), ('15%', '2. סיכום', '%')])

    def test_repeated_subheadings_above_unsplit_number_columns_are_not_data(self):
        rows = [('june', 'july'), ('total', 'total'), ('3.1 16.8 5.0', '2.7 9.9 5.2')]
        for meta, found in self._grid(rows):
            self.assertEqual(found, [])
            self.assertIn('table_row_uncertain', {w['reason'] for w in meta['warnings']})

    def test_spelled_out_check_amount_preserves_one_currency(self):
        cell = pdf_tables._Cell(0, 0, 1, 1)
        cell.text = "3,500,000 (שלושה מיליון חמש מאות אלף ש''ח) ₪"
        self.assertEqual(pdf_tables._unit([cell]), {'₪': "ש''ח"})
        cell.text = '125.3 אלף 2.7%'
        self.assertEqual(pdf_tables._unit([cell]), {'אלף': 'אלף', '%': '%'})

    def test_no_heading_on_continuation_never_inherits_the_previous_page(self):
        def paint(commands, draw, separate):
            for x in (40, 200, 360):
                commands.append(f'{x} 590 m {x} 710 l S')
            for y in (710, 670, 630, 590):
                commands.append(f'40 {y} m 360 {y} l S')
            for j, row in enumerate([('7.2', '8.3') if separate else ('east', 'west'),
                                     ('14.0', '17.0'), ('12.2', '13.3')]):
                for i, content in enumerate(row):
                    draw(content, 70+160*i, 685-40*j)
        digital_pdf(self.path, paint=paint)
        with PdfTextExtractor(read_pdf(self.path)[0]) as reader:
            first, first_meta = reader.page(1)
            second, second_meta = reader.page(2)
            self.assertEqual(len(values(first.splitlines(), first_meta)), 4)
            self.assertEqual(values(second.splitlines(), second_meta), [])
            self.assertEqual(len(second_meta['warnings']), 6)
            self.assertTrue(all(w['reason'] == 'table_column_uncertain' for w in second_meta['warnings']))

    def test_unexplained_splitting_and_an_authored_letter_spaced_heading(self):
        from pdf_text import _Glyph, _line_text
        def title(spaced):
            return [_Glyph(ch, i*9, i*9+5, 100, 12, i*9, explicit_space=spaced and i>0)
                    for i, ch in enumerate('תוידוס')]
        self.assertEqual(_line_text(title(False))[1], 'fragmented_characters')
        self.assertIsNone(_line_text(title(True))[1])
        self.assertEqual(_line_text([_Glyph('מ', 10, 16, 20, 11, 10, missing=True)])[1], 'unmapped_character')
        # Holam projects above the preceding alef in a Word export.
        self.assertEqual(_line_text([_Glyph('א', 10, 17, 20, 12, 10),
                                     _Glyph('\u05b9', 15, 16, 20, 12, 15.5),
                                     _Glyph('ל', 17, 24, 20, 12, 17)]), ('לֹא', None))
        # In a browser print the same dot can carry the entire base cluster.
        self.assertEqual(_line_text([_Glyph('א', 10, 17, 20, 16, 10),
                                     _Glyph('מ', 15.6, 16.2, 20, 1.4, 16.2),
                                     _Glyph('\u05b9', 16.2, 16.8, 20, 1.4, 16.2),
                                     _Glyph('ש', 26.2, 33, 20, 11, 26.2)]), ('שמֹא', None))

    def test_independent_amounts_in_a_single_cell_do_not_share_a_unit(self):
        def paint(commands, draw, separate):
            for x in (40, 200, 360):
                commands.append(f'{x} 560 m {x} 710 l S')
            for y in (710, 660, 610, 560):
                commands.append(f'40 {y} m 360 {y} l S')
            draw('city', 70, 680)
            draw('results', 240, 680)
            draw('north', 70, 630)
            draw('125.3 kg', 240, 640)
            draw('2.7%', 240, 620)
            draw('south', 70, 580)
            draw('126.2', 240, 590)
            draw('3.1%', 240, 570)
        digital_pdf(self.path, paint=paint)
        with PdfTextExtractor(read_pdf(self.path)[0]) as reader:
            for n in (1, 2):
                text, method = reader.page(n)
                cells = method['tables'][0]['cells']
                self.assertEqual(values(text.splitlines(), method),
                                 [('125.3 kg 2.7%', ['results'], 'north', None)])
                self.assertEqual(cells[3]['measurements'], [
                    {'length': 8, 'unit': 'kg'}, {'length': 4, 'unit': '%'}])
                self.assertEqual(cells[-1]['reason'], 'table_unit_uncertain')
                self.assertNotIn('headers', cells[-1])
        self.assertEqual(pdf_tables._parts('125.3 אלף 2.7%', {'אלף': 'אלף', '%': '%'}), [
            {'length': 9, 'unit': 'אלף'}, {'length': 4, 'unit': '%'}])


if __name__ == '__main__':
    unittest.main()
