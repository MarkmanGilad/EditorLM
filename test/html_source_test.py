"""Independent DOM selection oracle and fixed normalization expectations."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from bs4 import BeautifulSoup, NavigableString, Tag
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'resources/project-shell/tools'))
from html_source import extract_html, normalize_html_text
from source_coverage import extraction_coverage


def dom_location(node):
    parts = []
    while node.parent is not None:
        name = node.name if isinstance(node, Tag) else 'text()'
        siblings = [n for n in node.parent.contents
                    if (n.name if isinstance(n, Tag) else 'text()') == name]
        ordinal = next(i for i, n in enumerate(siblings, 1) if n is node)
        parts.append(f'{name}[{ordinal}]')
        node = node.parent
    return 'document/' + '/'.join(reversed(parts))


class HtmlPreservation(unittest.TestCase):
    def test_normalization_fixed_expectations(self):
        for raw, preserve, expected in [
            (' A\t \nB ', False, ' A B '),
            ('א\r\nב', False, 'א ב'),
            ('a\u00a0b', False, 'a\u00a0b'),
            (' < & > ', False, ' < & > '),
            (' a\r\n\t b\r', True, ' a\n\t b\n'),
            (' ', True, ' '), ('', False, ''),
        ]:
            self.assertEqual(normalize_html_text(raw, preserve), expected)

    def test_every_occurrence_has_ordered_offsets_or_explicit_omission(self):
        source = '''<!doctype html><html><head><title>Title</title><style>p::before {content:'CSS'}</style></head><body>
<div>before<p>same <b>same</b> &amp; <em>עברית</em></p>after<unknown-widget>FUTURE</unknown-widget>
<section><span>SPAN</span><abbr title="abbreviation">AB</abbr></section>
<a href="https://invalid.test/">LINK</a><p>hel<b>lo</b></p>
<table><tr><td>cell<table><tr><td>nested</td></tr></table>end</td><td>other</td></tr></table>
<ul><li>outer<ul><li>inner</li></ul>tail</li></ul><pre> \n<b> a\n  b\t c</b> </pre><code>  x\n y</code><pre> \n</pre>
<img src="logo.png" alt="ALT" title="TIP" aria-label="LABEL"><img src="data:image/png;base64,AA==">
<svg><title>SVG TITLE</title><desc>SVG DESC</desc><text>SVG TEXT</text><rect width="10"/></svg>
<input value="VALUE" placeholder="PLACE"><textarea>AREA</textarea><select><option value="choice">OPTION</option></select>
<span id="label">NAME</span><button aria-labelledby="label">BUTTON</button>
<noscript>FALLBACK</noscript><template><p>DORMANT</p></template>
<script>throw Error('DO NOT EXECUTE')</script><!-- comment -->
<iframe src="https://invalid.test/frame"></iframe><object data="local.pdf"></object><embed src="remote.bin"><canvas>CANVAS FALLBACK</canvas>
</div></body></html>'''
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'fixture.html'
            path.write_text(source, encoding='utf-8')
            with patch('socket.socket.connect', side_effect=AssertionError('network forbidden')), patch('subprocess.Popen', side_effect=AssertionError('execution forbidden')):
                text, entries, metadata = extract_html(path)
        inv = metadata['htmlInventory']
        soup = BeautifulSoup(source.encode(), 'html.parser')
        expected = []
        # Selection is independent of the extractor's BLOCKS/ATTRIBUTES and inventory.
        for node in soup.descendants:
            if isinstance(node, Tag):
                for attr in ('alt', 'title', 'aria-label', 'placeholder'):
                    if node.get(attr) and str(node[attr]).strip():
                        expected.append((dom_location(node) + '@' + attr, normalize_html_text(node[attr]), False))
                if node.name in ('input', 'button', 'option', 'meter', 'progress', 'param') and node.get('value'):
                    expected.append((dom_location(node) + '@value', normalize_html_text(node['value']), False))
            elif isinstance(node, NavigableString) and (str(node).strip() or any(a.name in ('pre', 'code') for a in node.parents)):
                omitted = type(node).__name__ in ('Comment', 'Doctype') or any(a.name in ('script', 'style') for a in node.parents)
                expected.append((dom_location(node), normalize_html_text(node, any(a.name in ('pre', 'code') for a in node.parents)), omitted))
        self.assertEqual([n['sourceLocation'] for n in inv['nodes']], [e[0] for e in expected])
        previous_end = 0
        for actual, (location, value, omitted) in zip(inv['nodes'], expected):
            if omitted:
                self.assertTrue(actual['omission'])
                self.assertNotIn('canonicalStart', actual)
            else:
                start, end = actual['canonicalStart'], actual['canonicalEnd']
                if actual['kind'] == 'text': self.assertGreaterEqual(start, previous_end)
                self.assertEqual(text[start:end], value, location)
                if actual['kind'] == 'text': previous_end = end
                start_line = text[:start].count('\n') + 1
                self.assertTrue(any(e['parsedTextLineStart'] <= start_line <= e['parsedTextLineEnd']
                                    and (location == e['sourceLocation'] or location.startswith(e['sourceLocation'] + '/')) for e in entries))
        self.assertTrue(inv['textComplete'])
        self.assertLess(text.index('before'), text.index('same'))
        self.assertLess(text.index('same'), text.index('after'))
        self.assertIn('hello', text)
        self.assertIn('[Alternative noscript] FALLBACK', text)
        self.assertIn('[Inactive template] DORMANT', text)
        self.assertEqual(text.count('NAME'), 1)
        self.assertEqual(text.count('same'), 2)
        self.assertEqual(len(inv['objects']), 6)
        self.assertGreater(inv['summaries']['presentation']['count'], 0)
        self.assertGreater(inv['summaries']['external-content']['count'], 0)
        for e in entries:
            self.assertTrue(e['sourceLocation'].startswith('document/'))
            self.assertLessEqual(e['parsedTextLineEnd'], len(text.splitlines()))

    def test_uninterpreted_code_keeps_resource_dependencies_unknown(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'fixture.html'
            path.write_text('<p>Body</p><style>p {background:url(remote.png)}</style><script>fetch("unknown")</script>')
            _, _, metadata = extract_html(path)
            record = {'format':'html','sourceSha256':'a'*64,'lastProcessed':{'canonicalTextSha256':'b'*64,'locationMapSha256':'c'*64}}
            coverage = extraction_coverage(path, record, metadata)
            external = next(d for d in coverage['domains'] if d['id'] == 'external-content')
            self.assertEqual(external['status'], 'pending')
            self.assertEqual(external['presence'], 'unknown')
            objects = next(d for d in coverage['domains'] if d['id'] == 'objects')
            self.assertEqual(objects['status'], 'pending')
            self.assertEqual(objects['presence'], 'unknown')

    def test_linked_stylesheet_does_not_prove_absent_objects(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'fixture.html'
            path.write_text('<link rel="stylesheet" href="local.css"><p>Body</p>')
            _, _, metadata = extract_html(path)
            record = {'format':'html','sourceSha256':'a'*64,'lastProcessed':{'canonicalTextSha256':'b'*64,'locationMapSha256':'c'*64}}
            coverage = extraction_coverage(path, record, metadata)
            objects = next(d for d in coverage['domains'] if d['id'] == 'objects')
            self.assertEqual(objects['presence'], 'unknown')
            self.assertEqual(objects['status'], 'pending')

    def test_labels_do_not_interrupt_prose_and_rows_preserve_empty_cells(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'fixture.html'
            path.write_text('<p>Before <a href="https://example.test" title="linked">linked</a> after <abbr title="expanded">AB</abbr>.</p><table><tr><td>A</td><td>B</td></tr><tr><td></td><td>C</td><td></td></tr></table>')
            text, entries, metadata = extract_html(path)
            self.assertIn('Before linked after AB.', text)
            self.assertEqual(text.count('linked'), 1)
            self.assertNotIn('https://example.test', text)
            self.assertIn('[HTML abbr @title] expanded', text)
            self.assertGreater(text.index('expanded'), text.index('after AB.'))
            self.assertIn('A | B', text)
            self.assertIn(' | C | ', text)
            inv = metadata['htmlInventory']
            title = next(n for n in inv['nodes'] if n.get('attribute') == 'title')
            self.assertEqual(title['aliasOf'], 'descendant-text')
            self.assertEqual(text[title['canonicalStart']:title['canonicalEnd']], 'linked')
            self.assertEqual(inv['references'][0]['target'], 'https://example.test')
            self.assertEqual(len([e for e in entries if e['kind'] == 'tr']), 2)

    def test_repeated_resources_are_deduplicated_without_dropping_objects(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'fixture.html'
            path.write_text('<img src="same.png">' * 12)
            _, _, metadata = extract_html(path)
            inv = metadata['htmlInventory']
            resources = inv['summaries']['external-content']
            self.assertEqual(resources['count'], 12)
            self.assertEqual(resources['uniqueCount'], 1)
            self.assertEqual(len(resources['items'][0]['examples']), 3)
            self.assertEqual(len(inv['objects']), 12)
            self.assertTrue(all(o['dependencyIds'] == [resources['items'][0]['id']] for o in inv['objects']))

    def test_unknown_tags_and_direct_text_are_not_selection_filters(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'fixture.html'
            path.write_text('<body>DIRECT<new-tag>NEW<p>PARA</p>TAIL</new-tag>END</body>')
            text, entries, meta = extract_html(path)
            self.assertEqual([text[n['canonicalStart']:n['canonicalEnd']] for n in meta['htmlInventory']['nodes']], ['DIRECT', 'NEW', 'PARA', 'TAIL', 'END'])
            self.assertEqual(meta['htmlInventory']['objects'], [])
            self.assertGreaterEqual(len(entries), 3)


if __name__ == '__main__':
    unittest.main()
