import sys
from pathlib import Path
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'))
from docx_page_view import map_entries, spans_adjacent_pages

class MappingTests(unittest.TestCase):
    def mapping(self, text, pages):
        return map_entries([text], [{'sourceLocation': 'paragraph[1]', 'kind': 'paragraph',
                                    'parsedTextLineStart': 1, 'parsedTextLineEnd': 1}], pages)[0]
    def test_hebrew_exact_page(self):
        text = 'עובדות המקרה מראות שהמבוטח מקיים בדירתו פינת עבודה קבועה'
        result = self.mapping(text, ['כותרת בלבד', text.replace(' ', '\n')])
        self.assertEqual((result['pageStart'], result['pageEnd']), (2, 2))
    def test_repeated_passage_is_not_guessed(self):
        text = 'Repeated complete statement appears on more than one physical page.'
        self.assertEqual(self.mapping(text, [text, text])['status'], 'unresolved')
    def test_cross_page_requires_complete_text(self):
        a = 'First half of a long paragraph with enough distinct characters. '
        b = 'Second half with more distinct characters and a meaningful conclusion.'
        result = self.mapping(a + b, ['header ' + a, 'header ' + b])
        self.assertEqual((result['pageStart'], result['pageEnd']), (1, 2))
        self.assertEqual(self.mapping(a + b, [a, 'Missing second half'])['status'], 'unresolved')
    def test_non_adjacent_fragments_are_not_a_mapping(self):
        a = 'First half of a paragraph with enough distinct characters. '
        b = 'Second half of the paragraph with a final and meaningful conclusion.'
        self.assertEqual(self.mapping(a + b, [a, 'another page', b])['status'], 'unresolved')
    def test_fragment_search_agrees_with_all_complete_splits(self):
        for text in ('a' * 48, 'a' * 47, 'abcd' * 26, 'אבגד' * 20 + 'ז' * 13):
            for split in (22, 23, 24, 25, 37, len(text) - 24, len(text) - 23):
                for gap in (-5, 0, 1, 3):
                    left, right = 'header' + text[:split] + 'end', 'start' + text[split + gap:] + 'footer'
                    expected = any(text[:k] in left and text[k:] in right for k in range(24, len(text) - 23))
                    self.assertEqual(spans_adjacent_pages(text, left, right), expected, (text, split, gap))
    def test_long_paragraph_needs_a_single_complete_page_pair(self):
        a, b = 'אב' * 6000, 'cd' * 4000
        pages = ['other text'] * 200 + [a, b]
        result = self.mapping(a + b, pages)
        self.assertEqual((result['pageStart'], result['pageEnd']), (201, 202))
        self.assertEqual(self.mapping(a + b, pages + [a, b])['reason'], 'ambiguous_text')
        self.assertEqual(self.mapping(a + b, [a[:-1], b])['status'], 'unresolved')
    def test_short_heading_is_not_unique_evidence(self):
        self.assertEqual(self.mapping('פסק הדין', ['פסק הדין'])['status'], 'unresolved')
    def test_changed_word_rejects_complete_match(self):
        text = 'This document says that the requested examination was not completed.'
        self.assertEqual(self.mapping(text, [text.replace('not ', '')])['status'], 'unresolved')

if __name__ == '__main__': unittest.main()
