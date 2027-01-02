"""Recover PDF table structure from visible rules, independently for each page.

Positions are in the same local writing axes as pdf_text. A physical border
is evidence for a cell boundary. Absence of text is never evidence of a merge.
"""

from bisect import bisect_right
from collections import Counter, defaultdict
import ctypes
from dataclasses import dataclass, field
import math
import re
import unicodedata

import pypdfium2 as pdfium
import pypdfium2.raw as raw


# A producer may paint a rule as several adjoining rectangles (Word), a
# stroked path, or a transformed subpath (browser print). Keep these tolerances
# below the width of a printable character. All coordinates are PDF points.
_SNAP = 1.25
_JOIN = 2.0
_MAX_CELLS = 4096
_MAX_SEGMENTS = 32000
_MAX_CROSSINGS = 250000
_NUMBER = re.compile(r'^[\s(]*[+\-−]?\s*[$€₪£]?\s*\d')
_SCALE = r'(?:אלף|אלפים|אלפי|מיליון|מיליונים|מיליוני|מיליארד|מיליארדים|מיליארדי|thousands?|millions?|billions?)'
_CURRENCY = r'(?:ש(?:["״]|\x27\x27)ח|שקלים|USD|EUR|NIS|ILS|[₪$€£])'
# A scale is part of a currency unit. Preserve the exact printed words and
# the currency together, including a Hebrew ב prefix outside the unit.
_UNIT = re.compile(
    r'[%٪‰₪$€£]|(?:(?<![^\W\d_])|(?<=\bב))(?:' + _SCALE + r'(?:\s+' + _CURRENCY + r')?|'
    + _CURRENCY + r'|ק["״]ג|ק["״]מ|ס["״]מ|מ["״]ר|מ["״]מ|מ["״]ג|'
    r'אחוזים|שעות|ימים|kg|mg|mm|km|cm|ml|kWh|°[CF])(?!\w)', re.I)
_SCALE_PREFIX = re.compile(_SCALE + r'(?=\s|$)', re.I)
_MULTIPLE_NUMBERS = re.compile(r'(?:[+\-−]?\d[\d,.٫٬]*[%٪]?\s+){2,}[+\-−]?\d[\d,.٫٬]*[%٪]?')


# A single cell may print both an absolute amount and a percentage on
# separate lines. Never apply just the last suffix to the entire cell.
_QUANTITY = re.compile(r'(?<!\S)[+\-−]?\d+(?:[.,٫٬]\d+)*\s*(?P<unit>' + _UNIT.pattern + r')(?=\s|$)', re.I)


def has_rtl_letters(text):
    """Arabic-Indic dates, punctuation and vowel signs alone do not determine the writing direction."""
    return not text.isascii() and any(c.isalpha() and c != 'ـ' and unicodedata.bidirectional(c) in ('R', 'AL')
                                      for c in text)


class _Limit(Exception):
    """A complex drawing must not prevent extraction of ordinary text."""


def _project(x, y, turn):
    return ((x, y), (-y, x), (-x, -y), (y, -x))[turn]


def _visible(path, color):
    r, g, b, alpha = (ctypes.c_uint() for _ in range(4))
    return color(path, r, g, b, alpha) and alpha.value > 0


def _rulings(page):
    """Read straight strokes and thin fills. Ignore wide background fills."""
    budget = _MAX_SEGMENTS
    fill, stroke = ctypes.c_int(), ctypes.c_int()
    x, y = ctypes.c_float(), ctypes.c_float()
    for path in page.get_objects(filter=[raw.FPDF_PAGEOBJ_PATH]):
        count = raw.FPDFPath_CountSegments(path)
        budget -= max(1, count)
        if budget < 0:
            raise _Limit
        if count < 2 or not raw.FPDFPath_GetDrawMode(path, fill, stroke):
            continue
        stroked = stroke.value and _visible(path, raw.FPDFPageObj_GetStrokeColor)
        filled = fill.value and _visible(path, raw.FPDFPageObj_GetFillColor)
        if not (stroked or filled):
            continue
        matrix = path.get_matrix()
        parent = path.container
        while parent is not None:
            matrix = matrix.multiply(parent.get_matrix())
            parent = parent.container
        start = last = None
        corners = []
        for index in range(count):
            segment = raw.FPDFPath_GetPathSegment(path, index)
            if not segment or not raw.FPDFPathSegment_GetPoint(segment, x, y):
                break
            point = matrix.on_point(x.value, y.value)
            if not all(map(math.isfinite, point)):
                break
            kind = raw.FPDFPathSegment_GetType(segment)
            if kind == raw.FPDF_SEGMENT_MOVETO:
                start = point
                corners = [point]
            elif kind == raw.FPDF_SEGMENT_LINETO and last is not None:
                if stroked:
                    yield last, point
                corners.append(point)
            else:
                corners = []
            if raw.FPDFPathSegment_GetClose(segment) and start is not None:
                if stroked:
                    yield point, start
                if filled and len(corners) in (4, 5):
                    xs, ys = (sorted(set(axis)) for axis in zip(*corners))
                    if len(xs) == len(ys) == 2:
                        if xs[1] - xs[0] <= 2.5:
                            yield (sum(xs)/2, ys[0]), (sum(xs)/2, ys[1])
                        elif ys[1] - ys[0] <= 2.5:
                            yield (xs[0], sum(ys)/2), (xs[1], sum(ys)/2)
                point = start
            last = point


def _join(segments):
    """Join collinear fragments, without closing a gap the size of a cell."""
    aligned = {}
    position = None
    for axis, a, b in sorted(segments):
        if position is None or axis - position > _SNAP:
            position = axis
            aligned[position] = []
        aligned[position].append((a, b))
    for axis, spans in aligned.items():
        a, b = min(spans)
        for start, end in sorted(spans):
            if start > b + _JOIN:
                yield axis, a, b
                a = start
            b = max(b, end)
        yield axis, a, b


def _networks(rulings, turn):
    """Connected components of intersecting rules, never a page-wide grid."""
    horizontal, vertical = [], []
    for p, q in rulings:
        a, b = _project(*p, turn)
        c, d = _project(*q, turn)
        if abs(a - c) < .2 and abs(b - d) > 3:
            vertical.append(((a + c)/2, min(-b, -d), max(-b, -d)))
        elif abs(b - d) < .2 and abs(a - c) > 3:
            horizontal.append((-(b + d)/2, min(a, c), max(a, c)))
    hs, vs = list(_join(horizontal)), list(_join(vertical))
    if len(hs) * len(vs) > _MAX_CROSSINGS:
        raise _Limit
    links = defaultdict(set)
    for i, (y, left, right) in enumerate(hs):
        for j, (x, top, bottom) in enumerate(vs):
            if left - _JOIN <= x <= right + _JOIN and top - _JOIN <= y <= bottom + _JOIN:
                links[i].add(~j)
                links[~j].add(i)
    while links:
        todo = {next(iter(links))}
        rows, cols = [], []
        while todo:
            key = todo.pop()
            if key not in links:
                continue
            todo.update(links.pop(key))
            if key < 0:
                cols.append(vs[~key])
            else:
                rows.append(hs[key])
        if len(rows) >= 3 and len(cols) >= 3:
            yield rows, cols


@dataclass
class _Cell:
    row: int
    col: int
    bottom: int
    right: int
    glyphs: list = field(default_factory=list)
    text: str = ''
    reason: str | None = None


def _edges(rules, across):
    result = defaultdict(set)
    for axis, low, high in rules:
        for i, (a, b) in enumerate(zip(across, across[1:])):
            if low <= a + _JOIN and high >= b - _JOIN:
                result[axis].add(i)
    return result


def _partition(xs, ys, rows, cols):
    """A merged cell must have a rectangular perimeter and no inner rule."""
    h, v = _edges(rows, xs), _edges(cols, ys)
    slots = {}
    for r, y in enumerate(ys[:-1]):
        for c, x in enumerate(xs[:-1]):
            if (r, c) in slots:
                continue
            if c not in h[y] or r not in v[x]:
                return None
            right, bottom = c + 1, r + 1
            while right < len(xs) and r not in v[xs[right]]:
                right += 1
            while bottom < len(ys) and c not in h[ys[bottom]]:
                bottom += 1
            if right == len(xs) or bottom == len(ys):
                return None
            cell = _Cell(r, c, bottom, right)
            for i in range(r, bottom):
                for j in range(c, right):
                    if ((i, j) in slots or (j in h[ys[i]]) != (i == r)
                            or (i in v[xs[j]]) != (j == c)
                            or (j in h[ys[i+1]]) != (i+1 == bottom)
                            or (i in v[xs[j+1]]) != (j+1 == right)):
                        return None
                    slots[i, j] = cell
    return slots


def _inside(glyph):
    return glyph.center, -glyph.baseline - .25 * glyph.height


def _heading_text(text):
    """Keep a complete unit label with the Hebrew heading it qualifies.

    Office can put a Latin parenthesis or currency symbol at the right
    edge of an RTL cell. Correct only a standalone unit token before an
    all-Hebrew label. A plain currency also needs a trailing scale.
    """
    prefix, space, label = text.partition(' ')
    if not space or not label or not all(ch == ' ' or '\u05b0' <= ch <= '\u05f4' for ch in label):
        return text
    if prefix in {'₪', '$', '€', '£'}:
        if not re.fullmatch('ב?' + _SCALE, label.rsplit(' ', 1)[-1]):
            return text
    elif not (prefix.startswith('(') and prefix.endswith(')') and _UNIT.fullmatch(prefix[1:-1])):
        return text
    return label + ' ' + prefix


def _unit(cells, *, heading=False, row_label=False):
    """Return printed units, keeping qualifiers separate from observations."""
    aliases = {'אחוזים': '%', 'שקלים': '₪', 'ש"ח': '₪', 'ש״ח': '₪', "ש''ח": '₪', 'ils': '₪',
               'nis': '₪', 'eur': '€', 'ק"ג': 'kg', 'ק״ג': 'kg'}
    units = {}
    for cell in cells:
        for match in _UNIT.finditer(cell.text):
            literal = match.group()
            before = cell.text[:match.start()].rstrip()
            if heading or row_label:
                after = cell.text[match.end():].lstrip()
                # A threshold in a heading ("over 5%", "up to 8 kg") has
                # its own number. It does not describe numbers in the body.
                if before[-1:].isdigit() or after[:1].isdigit():
                    continue
                # A row label can include explanatory prose. Accept only
                # explicit unit annotations there, e.g. "Distance (km)".
                if row_label and (before[-1:], after) not in {('(', ')'), ('[', ']')}:
                    continue
            # A check amount can repeat the number in words in parentheses.
            # Only a scale immediately following a digit scales that amount.
            scale = _SCALE_PREFIX.match(literal)
            if scale and _NUMBER.match(cell.text) and not before[-1:].isdigit():
                literal = literal[scale.end():].lstrip()
                if not literal:
                    continue
            key = literal.casefold()
            units.setdefault(aliases.get(key, key), literal)
    return units


def _parts(text, units):
    if not 2 <= len(units) <= 3:
        return None
    matches = list(_QUANTITY.finditer(text))
    if (len(matches) != len(units) or ' '.join(m.group() for m in matches) != text
            or {m['unit'] for m in matches} != set(units.values())):
        return None
    # Store lengths only. Readers resolve the literals in the bound text.
    return [{'length': len(m.group().encode('utf-16-le')) // 2, 'unit': m['unit']} for m in matches]


def _headers(cells):
    """A top label band, optional groups and an explicit unit band.

    Numeric-only first rows and apparent forms without a label band are not
    promoted to headings. A blank slot does not inherit the label above it.
    """
    by_row = defaultdict(list)
    for cell in cells:
        if cell.text:
            by_row[cell.row].append(cell)
    depth = 0
    while depth in by_row:
        row = by_row[depth]
        if all(_UNIT.fullmatch(c.text.strip('()[] ')) for c in row):
            if not depth:
                return 0
            depth += 1
            break
        if (len(row) == 1 and row[0].right == row[0].col+1) or any(
                _NUMBER.match(c.text) or re.search(r':\s*.*\d', c.text) for c in row):
            break
        if not any(any(ch.isalpha() for ch in c.text) for c in row):
            break
        depth += 1
        if not any(c.right - c.col > 1 for c in row):
            following = by_row.get(depth, [])
            if following and all(_UNIT.fullmatch(c.text.strip('()[] ')) for c in following):
                depth += 1
            elif (len(following) > 1 and len({c.text for c in following}) == 1
                  and any(ch.isalpha() for ch in following[0].text)
                  and any(_MULTIPLE_NUMBERS.search(c.text) for c in by_row.get(depth+1, []))):
                # A repeated subheading above a stack of unseparated numbers
                # cannot be reported as a separate observation in each column.
                for cell in following:
                    cell.reason = cell.reason or 'table_row_uncertain'
            break
    return depth


_UNIT_COLUMN = {'unit', 'units', 'unit of measure', 'יחידה', 'יחידות', 'יחידת מידה', 'יחידות מידה',
                'unité', 'unités', 'unité de mesure', 'unidad', 'unidades', 'unidad de medida',
                'وحدة', 'الوحدة', 'وحدات', 'الوحدات', 'وحدة القياس', 'وحدات القياس'}


def _labels(cells, width, depth, unit_cols, rtl):
    """Use only the leading field of a labelled, measured row as its stub.

    A trailing explanation can be the only text column in a table of codes.
    It must not reverse the table or lend its percentages to those codes.
    """
    leading = width-1 if rtl else 0
    if not depth or leading in unit_cols:
        return None
    data = [c for c in cells if c.row >= depth and c.text]
    if not any(_NUMBER.match(c.text) for c in data if c.col != leading and c.col not in unit_cols):
        return None
    stripe = [c for c in data if c.col == leading and c.right == leading+1]
    if not stripe:
        return None
    for cell in stripe:
        # A numbered criterion can start with "1. " followed by words.
        if _NUMBER.match(cell.text) and not re.match(r'^\d+[.)]\s+[^\W\d_]', cell.text):
            return None
        if not any(ch.isalpha() for ch in cell.text) or _UNIT.fullmatch(cell.text):
            return None
    return leading


def _changed_header(cells, depth, stub, units):
    """Stop before a second set of headings in a contiguous ruled grid.

    Reusing the same x coordinates is not sufficient proof that a later
    section still uses the first labels.
    """
    rows = defaultdict(list)
    for c in cells:
        if c.row >= depth and (c.col not in units or not _UNIT.fullmatch(c.text.strip('()[] '))):
            rows[c.row].append(c)
    seen_measurements = False
    for r in sorted(rows):
        values = rows[r]
        if any(_NUMBER.match(c.text) for c in values if c.col != stub):
            seen_measurements = True
        elif seen_measurements and sum(c.right-c.col for c in values) >= 2 and all(
                any(ch.isalpha() for ch in c.text) for c in values):
            return r
    return None


def _associations(cells, slots, width, depth, stub, unit_cols):
    # Indexes refer to this table alone. They point at ranges in the original
    # text instead of adding inferred statements or repeated headings to it.
    index = {id(cell): n for n, cell in enumerate(cells)}
    headings = {}
    for col in range(width):
        path = []
        for row in range(depth):
            parent = slots[row, col]
            if not path or parent is not path[-1]:
                path.append(parent)
        headings[col] = path
    labels = [tuple(c.text.casefold() for c in path) for path in headings.values()]
    frequency = Counter(labels)
    change = _changed_header(cells, depth, stub, unit_cols)
    for cell in cells:
        if cell.row < depth:
            yield {'role': 'column-header'}
            continue
        if change is not None and cell.row >= change:
            cell.reason = cell.reason or 'table_header_changed'
            yield {'role': 'unresolved'}
            continue
        if cell.col in unit_cols and cell.right == cell.col+1:
            yield {'role': 'unit'}
            continue
        if cell.col == stub and cell.right == stub+1:
            yield {'role': 'row-header'}
            continue
        path = headings[cell.col]
        row_label = slots[cell.row, stub] if stub is not None else None
        if not cell.reason:
            if _MULTIPLE_NUMBERS.search(cell.text):
                cell.reason = 'table_row_uncertain'
            elif (not path or cell.right != cell.col+1 or any(not p.text or p.reason for p in path)
                    or path[-1].right != path[-1].col+1 or frequency[labels[cell.col]] != 1
                    or any(p.bottom > depth for p in path)):
                cell.reason = 'table_column_uncertain'
            elif cell.bottom > cell.row+1 or (row_label and (
                    not row_label.text or row_label.reason or row_label.row < depth or row_label.right-row_label.col != 1)):
                cell.reason = 'table_row_uncertain'
        measurement = None
        numeric = _NUMBER.match(cell.text)
        if unit_cols and numeric and not cell.reason:
            if len(unit_cols) != 1:
                cell.reason = 'table_unit_uncertain'
            else:
                unit_col = next(iter(unit_cols))
                measurement = slots[cell.row, unit_col]
                if (not measurement.text or measurement.reason or measurement.row < depth
                        or measurement.right-measurement.col != 1
                        or any(c.reason for c in headings[unit_col])
                        or not _UNIT.fullmatch(measurement.text.strip('()[] '))):
                    cell.reason = 'table_unit_uncertain'
        attributes = {}
        units = {}
        if numeric and not cell.reason:
            attributes = _unit(reversed(path), heading=True)
            if row_label:
                attributes.update(_unit([row_label], row_label=True))
            if measurement:
                attributes.update(_unit([measurement]))
            units = {**attributes, **_unit([cell])}
        parts = None
        if len(units) > 1:
            if not attributes:
                parts = _parts(cell.text, units)
            if not parts:
                cell.reason = 'table_unit_uncertain'
        if units and not parts and not cell.reason and re.search(r'\d[%٪]?\s+[+\-−]?\d', cell.text):
            cell.reason = 'table_unit_uncertain'
        if cell.reason:
            yield {'role': 'unresolved'}
            continue
        result = {'role': 'value', 'headers': [index[id(c)] for c in path]}
        if row_label:
            result['rowHeader'] = index[id(row_label)]
        if measurement:
            result['unitCell'] = index[id(measurement)]
        if parts:
            result['measurements'] = parts
        elif units:
            result['unit'] = next(iter(units.values()))
        yield result


def _read_grid(xs, ys, slots, glyphs, decode, bands, turn):
    # Never turn e.g. a number printed across a divider into two unrelated
    # measurements. Keep the contiguous run together and qualify both cells.
    locations = {}
    for g in glyphs:
        x, y = _inside(g)
        r, c = bisect_right(ys, y)-1, bisect_right(xs, x)-1
        cell = slots[r, c]
        locations[id(g)] = cell
        if g.left < xs[cell.col]-_SNAP or g.right > xs[cell.right]+_SNAP:
            cell.reason = 'table_column_uncertain'
        if min(y-ys[cell.row], ys[cell.bottom]-y) < .13*g.height:
            cell.reason = 'table_row_uncertain'
    for band in bands(glyphs):
        previous = None
        for g in band:
            cell = locations[id(g)]
            if previous and g.left-previous.right < .12*min(g.height, previous.height):
                adjacent = locations[id(previous)]
                if cell is not adjacent:
                    reason = 'table_row_uncertain' if cell.col == adjacent.col else 'table_column_uncertain'
                    adjacent.reason = cell.reason = reason
                    locations[id(g)] = cell = adjacent
            cell.glyphs.append(g)
            previous = g
    cells = [cell for key, cell in slots.items() if key == (cell.row, cell.col) and cell.glyphs]
    for cell in cells:
        cell.text, issue = decode(cell.glyphs)
        cell.reason = cell.reason or issue
    depth = _headers(cells)
    width = len(xs)-1
    if depth and len([c for c in cells if c.row >= depth]) == 1 and width > 2:
        # One short word under an otherwise empty header can be a wrapped
        # heading in an empty form. Do not treat it as a measured value.
        only = next(c for c in cells if c.row >= depth)
        if not _NUMBER.match(only.text):
            only.reason = only.reason or 'table_row_uncertain'
    unit_cols = {c.col for c in cells if c.row < depth and c.right == c.col+1
                 and c.text.strip().casefold() in _UNIT_COLUMN}
    # Determine direction from the header band independently of which cells
    # contain prose. A page of codes can have all numbers on its leading edge.
    rtl = any(has_rtl_letters(c.text) for c in cells if c.row < (depth or 1))
    stub = _labels(cells, width, depth, unit_cols, rtl)
    if rtl:
        for cell in cells:
            if not cell.reason and (cell.row < depth or cell.col == stub):
                cell.text = _heading_text(cell.text)
    cells.sort(key=lambda c: (c.row, -c.col if rtl else c.col))
    entries = []
    for cell, info in zip(cells, _associations(cells, slots, width, depth, stub, unit_cols)):
        info.update(row=cell.row+1, column=width-cell.right+1 if rtl else cell.col+1)
        if cell.bottom > cell.row+1:
            info['rowSpan'] = cell.bottom-cell.row
        if cell.right > cell.col+1:
            info['columnSpan'] = cell.right-cell.col
        # Unrotate the two opposite corners back to PDF page coordinates.
        a = _project(xs[cell.col], -ys[cell.row], -turn % 4)
        b = _project(xs[cell.right], -ys[cell.bottom], -turn % 4)
        info['bounds'] = [round(f(u, v), 2) for f in (min, max) for u, v in zip(a, b)]
        if cell.reason:
            info['reason'] = cell.reason
        entries.append(info)
    return {'direction': 'rtl' if rtl else 'ltr', 'cells': entries}, [c.text for c in cells]


def page_rules(page):
    try:
        return list(_rulings(page))
    except (_Limit, pdfium.PdfiumError, ValueError, OverflowError):
        return None


def table_regions(rules, turn, glyphs, decode, bands):
    """Return ordered, disjoint regions. An unsafe grid consumes no text."""
    if rules is None:
        return [], {}, True
    if not rules:
        return [], {}, False
    try:
        candidates = []
        budget = _MAX_CELLS
        for rows, cols in _networks(rules, turn):
            xs = sorted({c[0] for c in cols})
            ys = sorted({r[0] for r in rows})
            if min(len(xs), len(ys)) < 3:
                continue
            budget -= (len(xs)-1)*(len(ys)-1)
            if budget < 0 or (len(candidates)+1)*len(glyphs) > 1000000:
                raise _Limit
            if any(b-a < 4 for axis in (xs, ys) for a, b in zip(axis, axis[1:])):
                continue
            candidates.append((xs, ys, _partition(xs, ys, rows, cols)))
    except _Limit:
        return [], {}, True
    claimed, unsafe, grids = set(), {}, []
    for xs, ys, slots in candidates:
        inside = [g for g in glyphs if xs[0] <= g.center < xs[-1] and ys[0] <= _inside(g)[1] < ys[-1]]
        if not inside:
            continue
        ids = {id(g) for g in inside}
        if slots is None or ids & claimed:
            # Incomplete ruling on a form does not itself place prose in doubt.
            if sum(g.text.isdigit() for g in inside) >= 2 or ids & claimed:
                unsafe.update(dict.fromkeys(ids, 'table_column_uncertain'))
        else:
            grids.append((xs, ys, slots, inside, ids))
        claimed.update(ids)
    result = []
    for xs, ys, slots, inside, ids in grids:
        if any(k in unsafe for k in ids):
            unsafe.update(dict.fromkeys(ids, 'table_column_uncertain'))
            continue
        populated = set()
        for g in inside:
            x, y = _inside(g)
            owner = slots[bisect_right(ys, y)-1, bisect_right(xs, x)-1]
            populated.add((owner.row, owner.col))
        if len({r for r, c in populated}) < 2 or len({c for r, c in populated}) < 2:
            continue  # Blank form fields, a list or one boxed paragraph.
        table, values = _read_grid(xs, ys, slots, inside, decode, bands, turn)
        result.append((-ys[0], xs[0], ids, table, values))
    return sorted(result, key=lambda item: (-item[0], item[1])), unsafe, False


def aligned_regions(bands, segments, decode, unsafe, turn, make_bands):
    """A borderless numeric table needs sustained, unique alignment between
    a label band and successive data bands. A numeric list beside prose or
    an incomplete grid is not evidence of a shared heading.
    """
    result = []
    rows = [list(segments(band)) for band in bands]

    def measured(row):
        return sum(any(g.text.isdigit() for g in s) and
                   not any(g.text.isalpha() for g in s) for s in row) >= 2

    def follows(i):
        return (i < len(rows) and len(rows[i]) >= 2 and measured(rows[i])
                and bands[i-1][0].baseline-bands[i][0].baseline <= 4*max(
                    bands[i-1][0].height, bands[i][0].height))

    i = 0
    while i < len(rows):
        header = rows[i]
        begin = i
        labels = len(header) >= 2 and all(any(g.text.isalpha() for g in s) for s in header)
        if not labels and not measured(header):
            i += 1
            continue
        i += 1
        while follows(i):
            i += 1
        block = rows[begin:i]
        if len(block) < 2:
            continue
        # No borrowing a header from a different column count, even if a
        # single value happens to be exactly underneath it.
        width = len(header)
        confident = (labels and len(block) >= 3 and all(len(row) == width for row in block)
                     and width*len(block) <= _MAX_CELLS)
        ranges = []
        if confident:
            for column in zip(*block):
                left = [s[0].left for s in column]
                right = [s[-1].right for s in column]
                centers = [(a+b)/2 for a, b in zip(left, right)]
                tolerance = .6*max(s[0].height for s in column)
                if (min(max(a)-min(a) for a in (left, right, centers)) > tolerance
                        or (ranges and min(left)-ranges[-1][1] < tolerance)):
                    confident = False
                    break
                ranges.append((min(left), max(right)))
        if not confident:
            if labels and len(block) == 2 and len(block[0]) != len(block[1]) and any(
                    any(g.text.isalpha() for g in segment) for segment in block[1]):
                continue  # Two-line page furniture, not a repeated numeric band.
            for row in block[1 if labels else 0:]:
                for segment in row:
                    if any(g.text.isdigit() for g in segment):
                        unsafe[id(segment[0])] = 'table_column_uncertain'
            continue
        xs = [ranges[0][0]-1] + [(a[1]+b[0])/2 for a, b in zip(ranges, ranges[1:])] + [ranges[-1][1]+1]
        ys = [-bands[begin][0].baseline-bands[begin][0].height]
        for a, b in zip(bands[begin:i-1], bands[begin+1:i]):
            ys.append((_inside(a[0])[1]+_inside(b[0])[1])/2)
        ys.append(-bands[i-1][0].baseline+bands[i-1][0].height/3)
        slots = {(r, c): _Cell(r, c, r+1, c+1) for r in range(len(block)) for c in range(width)}
        group = [g for row in bands[begin:i] for g in row]
        if any(id(g) in unsafe for g in group):
            continue
        if not all(ys[r] <= _inside(g)[1] < ys[r+1] for r, row in enumerate(bands[begin:i]) for g in row):
            unsafe.update(dict.fromkeys((id(g) for g in group), 'table_row_uncertain'))
            continue
        table, values = _read_grid(xs, ys, slots, group, decode, make_bands, turn)
        table['structure'] = 'alignment'
        result.append((-ys[0], xs[0], {id(g) for g in group}, table, values))
    return result
