"""Page-local PDF text selection. Positions are visual, returned text is logical."""

import ctypes
from dataclasses import dataclass
import math
import re
import unicodedata

import pypdfium2 as pdfium
import pypdfium2.raw as raw
from pypdf.generic import NullObject

from pdf_tables import aligned_regions, has_rtl_letters, page_rules, table_regions

EXTRACTION_VERSION = 2
_HEBREW = re.compile(r'[\u05d0-\u05f2\ufb1d-\ufb4f]')
_MIRROR = str.maketrans('()[]{}<>', ')(][}{><')
# An LTR island can contain multiple words, identifiers and formatted numbers.
# Keep Arabic-Indic digits with their signs, grouping marks and decimal separator.
_LTR = re.compile(
    r'[+\-−]?[$€₪£]?[A-Za-z\d\u00c0-\u02af\u0300-\u036f]+'
    r"(?:[ \t.,٫٬:/'_@&+\-−–]*[A-Za-z\d\u00c0-\u02af\u0300-\u036f]+)*[%٪‰°₪$€£]?"
)


def _logical(visual):
    """Invert visual runs, never the code points inside a grapheme or LTR run."""
    if not has_rtl_letters(visual):
        # Chromium may draw a parenthesized Latin unit on a new line of
        # an RTL cell with opposite Unicode delimiters. Only a whole,
        # unambiguously paired run can be corrected without RTL context.
        if (len(visual) > 2 and visual[0] in ')]}' and visual[-1] == visual[0].translate(_MIRROR)
                and not any(ch in '()[]{}' for ch in visual[1:-1])):
            return visual[-1] + visual[1:-1] + visual[0]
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
    explicit_space: bool = False
    missing: bool = False

    @property
    def center(self):
        return (self.left + self.right) / 2


def _glyphs(page, text):
    # Use the same visible crop in page coordinates for every /Rotate value.
    # /Rotate changes the viewer, not positions relative to the text baseline.
    x0, y0, x1, y1 = page.get_bbox()
    box = raw.FS_RECTF()
    x, y = ctypes.c_double(), ctypes.c_double()
    explicit_space = False
    for i in range(text.count_chars()):
        code = raw.FPDFText_GetUnicode(text, i)
        missing = raw.FPDFText_HasUnicodeMapError(text, i) == 1
        if not 0 < code <= 0x10ffff or 0xd800 <= code <= 0xdfff:
            if not missing:
                continue
            code = 0xfffd
        ch = chr(code)
        if ch.isspace() or unicodedata.category(ch) in ('Cc', 'Cf'):
            if ch.isspace():
                # Some browser prints add a zero-width space at the origin
                # of a detached combining glyph using a one-point font.
                explicit_space = raw.FPDFText_IsGenerated(text, i) == 0 and abs(raw.FPDFText_GetFontSize(text, i)) > 1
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
        yield turn, _Glyph(ch, left, right, oy, max(1.0, top - bottom), ox, explicit_space, missing)
        explicit_space = False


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


def _blocks(lines, uncertain):
    """Read a stable gutter column by column, including short continuations."""
    columns = []
    rtl = False
    for row in lines:
        cells = list(_segments(row))
        if columns:
            owners = [[i for i, col in enumerate(columns)
                       if cell[-1].right >= col[-1][0].left and cell[0].left <= col[-1][-1].right]
                      for cell in cells]
            if all(len(indices) == 1 for indices in owners) and len({i[0] for i in owners}) == len(cells):
                for cell, (i,) in zip(cells, owners):
                    columns[i].append(cell)
                continue
            if (len(cells) > 1 and all(len(col) >= 2 for col in columns)
                    and any(len(indices) > 1 for indices in owners)):
                for cell, indices in zip(cells, owners):
                    if len(indices) > 1 and any(g.text.isdigit() for g in cell):
                        uncertain[id(cell[0])] = 'ambiguous_columns'
            for col in (reversed(columns) if rtl else columns):
                yield from col
            columns = []
        if len(cells) == 1:
            yield cells[0]
        else:
            rtl = any(has_rtl_letters(g.text) for g in row)
            columns = [[cell] for cell in cells]
    for col in (reversed(columns) if rtl else columns):
        yield from col


_FRAGMENTED = re.compile(r'(?<!\S)(?:[\u05d0-\u05ea] ){3,}[\u05d0-\u05ea](?!\S)')
_BROKEN_NUMBER = re.compile(
    r'(?<![\w/])[%٪]\d|\d−(?!\d)|(?<!\S)−\s+\d|'
    r'\d(?:\s+[./]\s*|[./]\s+)\d{1,4}\s*[./]\s*\d|\d[./]\d{1,4}(?:\s+[./]\s*|[./]\s+)\d|'
    r'(?<!\d)(?:\d ){3,}\d(?!\d)'
)


def _reading_issue(value):
    if _BROKEN_NUMBER.search(value):
        return 'number_order_uncertain'
    if value in {'לא', 'אין', 'אינו', 'אינה', 'ללא'}:
        return 'detached_negation'
    if value in {'−', '%', '٪', '‰', '₪', '$', '€'}:
        return 'detached_unit'
    return None


def _line_text(line):
    bases, marks = [], []
    reason = None
    for glyph in line:
        if unicodedata.category(glyph.text).startswith('M'):
            marks.append(glyph)
            continue
        if glyph.missing or glyph.text == '\ufffd':
            reason = 'unmapped_character'
        if bases and abs(glyph.center - bases[-1].center) < .04 * glyph.height:
            if glyph.text == bases[-1].text and abs(glyph.origin-bases[-1].origin) <= .1:
                continue  # overprinted bold with the same origin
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
                # A holam normally sits over the upper left of its letter.
                # In Word it may project into the preceding box (e.g. מֹא).
                # A shared origin above always takes precedence, including וֹ.
                if mark.text in '\u05b9\u05ba':
                    base = next((g for g in bases[cursor:cursor+2] if _HEBREW.match(g.text)
                                 and abs(g.left-mark.center) <= .16*g.height), None)
                if base is None and bases and bases[cursor].text[0].isalpha() and abs(bases[cursor].center - mark.center) <= mark.height * .65:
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
    scale = max(g.height for g in line) if marks else 0.0
    mark_gap = .20 * scale
    parts = []
    prev = None
    for glyph in bases:
        gap = .14 * min(glyph.height, prev.height) if prev else 0.0
        if prev and (len(glyph.text) > 1 or len(prev.text) > 1):
            gap = max(gap, mark_gap)
            if prev.height < .2*scale and '\u05b9' in prev.text and not glyph.explicit_space:
                # When Chrome maps the whole cluster to the dot's tiny ink
                # box, reserve the missing base advance within this word.
                gap = .7*scale
        if prev and glyph.left - prev.right > gap:
            parts.append(' ')
        parts.append(glyph.text)
        prev = glyph
    visual = ''.join(parts)
    # Letter-spaced titles may contain actual authored space glyphs. Only
    # qualify unexplained splitting caused by the positions themselves.
    if _FRAGMENTED.search(visual) and sum(g.explicit_space for g in bases) < 3:
        reason = reason or 'fragmented_characters'
    return unicodedata.normalize('NFC', _logical(visual)), reason


def _cell_text(glyphs):
    values = []
    reason = None
    for band in _bands(glyphs):
        value, issue = _line_text(band)
        values.append(value)
        reason = reason or issue
    # A unit or negation may legitimately be alone on its own wrapped line.
    value = ' '.join(values)
    issue = _reading_issue(value)
    return value, reason or (issue if issue not in ('detached_unit', 'detached_negation') else None)


def _utf16_length(text):
    return len(text.encode('utf-16-le')) // 2


def flatten_page(text, method):
    """Rebase page-local positions to the direct route's single line.

    Columns are one-based UTF-16 code units, matching the source reader.
    Only the text produced here is indexed. No offsets come from PDFium.
    """
    if not method.get('tables') and not method.get('warnings'):
        return
    offsets = []
    column = 1
    for part in text.splitlines():
        length = _utf16_length(' '.join(part.split()))
        offsets.append((column, length))
        column += length + 1
    for table in method.get('tables', ()):
        for cell in table['cells']:
            cell['startColumn'] = offsets[cell['line']-1][0]
            cell['line'] = 1
    for issue in method.get('warnings', ()):
        if 'line' in issue:
            start, length = offsets[issue['line']-1]
            issue.update(line=1, startColumn=start, length=length)


def _spatial(page, text, rules):
    lines, issues, groups, tables = [], [], {}, []
    for turn, glyph in _glyphs(page, text):
        groups.setdefault(turn, []).append(glyph)
    for turn, group in sorted(groups.items(), key=lambda item: -len(item[1])):
        regions, unsafe, limited = table_regions(rules, turn, group, _cell_text, _bands)
        if limited:
            issues.append({'reason': 'table_geometry_unavailable'})
        occupied = set().union(*(region[2] for region in regions))
        bands = list(_bands(g for g in group if id(g) not in occupied))
        if bands and not limited:
            # Do not join side labels across a ruled table or bridge two
            # unrelated page regions that happen to use the same alignment.
            baselines = {id(g): g.baseline for g in group} if regions else {}
            extents = [(min(baselines[key] for key in ids), top) for top, _, ids, _, _ in regions]
            additional = []
            gap = []
            for band in bands:
                if any(lo <= band[0].baseline <= hi for lo, hi in extents):
                    if gap:
                        additional.extend(aligned_regions(gap, _segments, _cell_text, unsafe, turn, _bands))
                        gap = []
                else:
                    gap.append(band)
            if gap:
                additional.extend(aligned_regions(gap, _segments, _cell_text, unsafe, turn, _bands))
            if additional:
                occupied.update(*(region[2] for region in additional))
                regions = sorted(regions + additional, key=lambda item: (-item[0], item[1]))
                bands = [band for band in bands if id(band[0]) not in occupied]
        remaining = iter(bands)
        first = next(remaining, None)

        def ordinary(stop):
            nonlocal first
            while first and first[0].baseline >= stop:
                yield first
                first = next(remaining, None)

        for top, _, _, table, values in [*regions, (-math.inf, 0, None, None, None)]:
            for segment in _blocks(ordinary(top), unsafe):
                value, reason = _line_text(segment)
                if not value:
                    continue
                lines.append(value)
                reason = reason or next((unsafe[id(g)] for g in segment if id(g) in unsafe), None)
                reason = reason or _reading_issue(value)
                if reason:
                    issues.append({'line': len(lines), 'reason': reason})
            if not table:
                break
            tables.append(table)
            for cell, value in zip(table['cells'], values):
                lines.append(value)
                cell.update(line=len(lines), startColumn=1, length=_utf16_length(value))
                if cell.get('reason'):
                    issues.append({'line': len(lines), 'reason': cell['reason']})
    return '\n'.join(lines), issues, tables


def _result(text, method, issues=None, tables=None):
    method_info = {'version': EXTRACTION_VERSION, 'method': method}
    if issues:
        method_info['warnings'] = issues
    if tables:
        method_info['tables'] = tables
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
                    rtl = has_rtl_letters(content)
                    rules = page_rules(page) if content else []
                    aligned_numbers = re.search(r'\d[^\r\n]*[ \t]{2,}\d|(?:^|[\r\n])\s*[+\-−]?\d[\d,.]*%?\s*(?=[\r\n]|$)', content)
                    if rtl or rules is None or rules or aligned_numbers:
                        value, issues, tables = _spatial(page, text, rules)
                        # LTR pages with an incomplete grid still require a warning.
                        uncertain_grid = any(w['reason'].startswith('table_') for w in issues)
                        if value and (has_rtl_letters(value) if rtl else (tables or uncertain_grid)):
                            return _result(value, 'pdfium-positions', issues, tables)
                finally:
                    text.close()
            finally:
                page.close()
        except (pdfium.PdfiumError, IndexError, ValueError, AttributeError):
            pass
        plain = source.extract_text() or ''
        if has_rtl_letters(plain):
            return _result(plain, 'plain', [{'reason': 'positions_unavailable'}])
        # Preserve LTR selection including layout on ties.
        layout = source.extract_text(extraction_mode='layout') or ''
        if has_rtl_letters(layout):
            # Only layout saw the RTL text. Retain it with an explicit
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
