"""Page-local PDF text selection. Positions are visual, returned text is logical."""

import ctypes
from dataclasses import dataclass
import math
import re
import unicodedata

import pypdfium2 as pdfium
import pypdfium2.raw as raw
from pypdf.generic import NullObject

EXTRACTION_VERSION = 1
_HEBREW = re.compile(r'[\u05d0-\u05f2\ufb1d-\ufb4f]')
_MIRROR = str.maketrans('()[]{}<>', ')(][}{><')
# An LTR island can contain multiple words, identifiers and formatted numbers.
# Surrounding Hebrew punctuation does not belong to the island.
_LTR = re.compile(
    r'(?:[+\-−]?(?:[$€₪])?)?[A-Za-z0-9\u00c0-\u02af]+'
    r"(?:[ \t.,:/'_@&+\-−–]*[A-Za-z0-9\u00c0-\u02af]+)*[%‰°₪$€]?"
)


def _logical(visual):
    """Invert visual runs, never the code points inside a grapheme or LTR run."""
    if not _HEBREW.search(visual):
        return visual
    pieces = []
    start = 0
    for match in _LTR.finditer(visual):
        pieces.extend(_rtl_clusters(visual[start:match.start()]))
        pieces.append(match.group())
        start = match.end()
    pieces.extend(_rtl_clusters(visual[start:]))
    logical = ''.join(reversed(pieces))
    # Some producers already mirror delimiters in the Unicode map.
    # Use the adjacent word boundary for each one, including multiple
    # pairs and a clause continued on the next physical line.
    chars = list(logical)
    for i, ch in enumerate(logical):
        if ch not in '()[]{}':
            continue
        before = logical[i-1] if i else ' '
        after = logical[i+1] if i+1 < len(logical) else ' '
        starts = before.isspace() or before in '([{'
        ends = after.isspace() or after in ')]},.:;!?'
        if (starts and not ends and ch in ')]}') or (ends and not starts and ch in '([{'):
            chars[i] = ch.translate(_MIRROR)
    return ''.join(chars)


def _rtl_clusters(text):
    clusters = []
    for ch in text.translate(_MIRROR):
        if unicodedata.combining(ch) and clusters:
            clusters[-1] += ch
        else:
            clusters.append(ch)
    return clusters


@dataclass(slots=True)
class _Glyph:
    text: str
    left: float
    right: float
    baseline: float
    height: float
    origin: float

    @property
    def center(self):
        return (self.left + self.right) / 2


def _glyphs(page, text):
    # Use the same visible crop in page coordinates for every /Rotate value.
    # /Rotate changes the viewer, not positions relative to the text baseline.
    x0, y0, x1, y1 = page.get_bbox()
    box = raw.FS_RECTF()
    x, y = ctypes.c_double(), ctypes.c_double()
    for i in range(text.count_chars()):
        code = raw.FPDFText_GetUnicode(text, i)
        if not 0 < code <= 0x10ffff or 0xd800 <= code <= 0xdfff:
            continue
        ch = chr(code)
        if ch.isspace() or unicodedata.category(ch) in ('Cc', 'Cf'):
            continue
        if not raw.FPDFText_GetLooseCharBox(text, i, box) or not raw.FPDFText_GetCharOrigin(text, i, x, y):
            raise ValueError('Missing character position')
        left, right, bottom, top = box.left, box.right, box.bottom, box.top
        if right < x0 or left > x1 or top < y0 or bottom > y1:
            continue
        if not all(map(math.isfinite, (left, right, top, bottom, x.value, y.value))):
            raise ValueError('Invalid character position')
        # Character rotation (unlike /Rotate) changes the baseline axes.
        # Project quarter turns into local writing coordinates, keeping
        # differently oriented margin notes separate from the body.
        angle = raw.FPDFText_GetCharAngle(text, i)
        if not math.isfinite(angle) or angle < 0:
            raise ValueError('Missing text orientation')
        # A negative Tf reverses both glyph axes. Some text layers combine
        # this with a reflected canvas and negative horizontal scaling, so
        # PDFium reports a half turn for upright glyphs.
        if raw.FPDFText_GetFontSize(text, i) < 0:
            angle += math.pi
        turn = round(angle / (math.pi / 2)) % 4
        ox, oy = x.value, y.value
        if turn == 1:
            left, right, bottom, top, ox, oy = -top, -bottom, left, right, -oy, ox
        elif turn == 2:
            left, right, bottom, top, ox, oy = -right, -left, -top, -bottom, -ox, -oy
        elif turn == 3:
            left, right, bottom, top, ox, oy = bottom, top, -right, -left, oy, -ox
        yield turn, _Glyph(ch, left, right, oy, max(1.0, top - bottom), ox)


def _bands(glyphs):
    """Group by local baseline, tolerating font changes within a line."""
    line = []
    for glyph in sorted(glyphs, key=lambda g: -g.baseline):
        if line and line[0].baseline - glyph.baseline > .28 * max(line[0].height, glyph.height):
            yield sorted(line, key=lambda g: g.center)
            line = []
        line.append(glyph)
    if line:
        yield sorted(line, key=lambda g: g.center)


def _segments(line):
    # Very wide whitespace separates blocks. A gutter that persists down
    # successive rows is read column by column, never as one long sentence.
    start = 0
    for i in range(1, len(line)):
        a, b = line[i-1], line[i]
        if b.left - a.right > 1.8 * max(a.height, b.height):
            yield line[start:i]
            start = i
    yield line[start:]


def _blocks(lines):
    columns = []
    for row in lines:
        cells = list(_segments(row))
        rtl = any(_HEBREW.search(g.text) for g in row)
        if rtl:
            cells.reverse()
        if columns and (len(cells) != len(columns) or any(
                cell[-1].right < col[-1][0].left or cell[0].left > col[-1][-1].right
                for cell, col in zip(cells, columns))):
            for col in columns:
                yield from col
            columns = []
        if len(cells) == 1:
            yield cells[0]
        elif not columns:
            columns = [[cell] for cell in cells]
        else:
            for col, cell in zip(columns, cells):
                col.append(cell)
    for col in columns:
        yield from col


def _line_text(line):
    bases, marks = [], []
    reason = None
    for glyph in line:
        if unicodedata.category(glyph.text).startswith('M'):
            marks.append(glyph)
            continue
        if glyph.text == '\ufffd':
            reason = 'unmapped_character'
        if bases and abs(glyph.center - bases[-1].center) < .04 * glyph.height:
            if glyph.text == bases[-1].text:
                continue  # overprinted bold
            reason = 'overlapping_characters'
        bases.append(glyph)
    # PDFium can split a composite glyph into equal slices, all sharing
    # one origin. A shin dot can then be closer to the *next* letter.
    # Prefer the shared origin and rejoin the slices before measuring gaps.
    if marks:
        by_origin = {g.origin: g for g in bases if g.text.isalpha()}
        cursor = 0
        loose = []
        for mark in marks:
            base = by_origin.get(mark.origin)
            if base is None:
                while cursor + 1 < len(bases) and abs(bases[cursor+1].center - mark.center) < abs(bases[cursor].center - mark.center):
                    cursor += 1
                if bases and bases[cursor].text[0].isalpha() and abs(bases[cursor].center - mark.center) <= mark.height * .65:
                    base = bases[cursor]
            if base is None:
                reason = 'unbound_mark'
                loose.append(mark)
            else:
                base.text += mark.text
                base.left = min(base.left, mark.left)
                base.right = max(base.right, mark.right)
        if loose:
            bases = sorted(bases + loose, key=lambda g: g.center)
    # Composite glyph boxes can be tight ink bounds, not full font boxes.
    # Use a line-scale floor only next to marks; otherwise retain local spacing.
    mark_gap = .20 * max(g.height for g in line) if marks else 0.0
    parts = []
    prev = None
    for glyph in bases:
        gap = .14 * min(glyph.height, prev.height) if prev else 0.0
        if prev and (len(glyph.text) > 1 or len(prev.text) > 1):
            gap = max(gap, mark_gap)
        if prev and glyph.left - prev.right > gap:
            parts.append(' ')
        parts.append(glyph.text)
        prev = glyph
    return unicodedata.normalize('NFC', _logical(''.join(parts))), reason


def _spatial(page, text):
    lines, issues, groups = [], [], {}
    for turn, glyph in _glyphs(page, text):
        groups.setdefault(turn, []).append(glyph)
    for group in sorted(groups.values(), key=len, reverse=True):
        for segment in _blocks(_bands(group)):
            value, reason = _line_text(segment)
            if value:
                lines.append(value)
            if reason:
                issues.append({'line': max(1, len(lines)), 'reason': reason})
    return '\n'.join(lines), issues


def _result(text, method, issues=None):
    method_info = {'version': EXTRACTION_VERSION, 'method': method}
    if issues:
        method_info['warnings'] = issues
    return text, method_info


def no_contents(page):
    return '/Contents' not in page or isinstance(page['/Contents'], NullObject)


class PdfTextExtractor:
    """One native reader per input, with short-lived page/text-page handles."""

    def __init__(self, reader):
        self.reader = reader
        self.document = None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        if self.document is not None:
            self.document.close()

    def page(self, number):
        source = self.reader.pages[number-1]
        if no_contents(source):
            return _result('', 'no-contents')
        content = ''
        try:
            if self.document is None:
                self.document = pdfium.PdfDocument(self.reader.stream.getvalue())
            if len(self.document) != len(self.reader.pages):
                raise ValueError('Physical page count differs')
            page = self.document[number-1]
            try:
                text = page.get_textpage()
                try:
                    content = text.get_text_range() if text.count_chars() else ''
                    if _HEBREW.search(content):
                        value, issues = _spatial(page, text)
                        if _HEBREW.search(value):
                            return _result(value, 'pdfium-positions', issues)
                finally:
                    text.close()
            finally:
                page.close()
        except (pdfium.PdfiumError, IndexError, ValueError, AttributeError):
            pass
        plain = source.extract_text() or ''
        if _HEBREW.search(plain):
            return _result(plain, 'plain', [{'reason': 'positions_unavailable'}])
        # Preserve the existing non-Hebrew selection including layout on ties.
        layout = source.extract_text(extraction_mode='layout') or ''
        if _HEBREW.search(layout):
            # Only layout saw the Hebrew. Retain it with an explicit
            # warning instead of silently dropping an entire script.
            return _result(layout, 'layout', [{'reason': 'positions_unavailable'}])
        # Independent agreement on word boundaries outweighs extra spaces
        # inserted by the layout engine inside otherwise intact Latin words.
        plain_words = ' '.join(plain.split())
        layout_words = ' '.join(layout.split())
        if content and plain_words != layout_words and plain_words == ' '.join(content.split()):
            return _result(plain, 'plain')
        if len(plain_words) > len(layout_words):
            return _result(plain, 'plain')
        return _result(layout, 'layout')


class SavedPdfText:
    """Read only the bound canonical generation, indexed once by physical page."""

    def __init__(self, root, source, record):
        import hashlib
        import json
        from project_layout import existing_project_path
        from source_state import fingerprint_canonical_locations
        from pdf_inventory_contract import valid_pdf_inventory

        saved = record['lastProcessed']
        version = record['versions'][record['currentVersion']]
        content = existing_project_path(root, saved['parsedTextPath']).read_bytes()
        data = existing_project_path(root, saved['locationMapPath']).read_bytes()
        mapping = json.loads(data)
        if (not isinstance(mapping, dict) or not record['sourceId'] or version['canonicalRevision'] < 1
                or any(version.get(k) != saved.get(k) for k in (
                    'sourceSha256', 'canonicalTextSha256', 'locationMapSha256', 'parsedTextPath', 'locationMapPath'))
                or saved.get('sourceSha256') != record['sourceSha256'] or mapping.get('sourcePath') != source
                or mapping.get('sourceSha256') != record['sourceSha256']
                or hashlib.sha256(content).hexdigest() != saved.get('canonicalTextSha256')
                or hashlib.sha256(data).hexdigest() != saved.get('locationMapSha256')
                or mapping.get('canonicalTextSha256') != saved.get('canonicalTextSha256')
                or not valid_pdf_inventory(mapping.get('pdfInventory'), record['sourceSha256'])):
            raise ValueError('Invalid PDF publication identity')
        entries = mapping.get('entries')
        if (not isinstance(entries, list) or any(not isinstance(e, dict) for e in entries)
                or fingerprint_canonical_locations(entries) != version.get('locationsSha256')):
            raise ValueError('Invalid PDF publication locations')
        self.lines = content.decode('utf-8').splitlines()
        self.pages = {}
        self.count = len(mapping['pdfInventory']['pages'])
        for entry in entries:
            if entry.get('kind') in ('pdf-appearance-review', 'alternative-result'):
                continue
            page = entry.get('pageNumber')
            a, b = entry.get('parsedTextLineStart'), entry.get('parsedTextLineEnd')
            if (type(page) is not int or not 1 <= page <= self.count or page in self.pages
                    or entry.get('sourceLocation') != f'page[{page}]' or entry.get('sourcePath', source) != source
                    or type(a) is not int or type(b) is not int or not 1 <= a <= b <= len(self.lines)):
                raise ValueError('Invalid PDF page or canonical text range')
            self.pages[page] = entry

    def page(self, number, kind=None):
        entry = self.pages.get(number)
        if not entry and kind is None:
            return ''
        if not entry or entry['kind'] not in ((kind,) if kind else ('pdf-page', 'pdf-selectable')):
            raise ValueError('Unexpected canonical page kind')
        return '\n'.join(self.lines[entry['parsedTextLineStart'] - 1:entry['parsedTextLineEnd']])
